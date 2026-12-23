// The database schema, as numbered migrations. Each one runs once, in order, and is recorded in
// schema_migrations; a database already at the latest version is left as it is. A migration
// runs in a single transaction: if any statement fails, none of it stays, and the server doesn't
// start (with a database half migrated it could lose data). No statement that can't run inside
// a transaction (CREATE INDEX CONCURRENTLY, VACUUM) goes in a migration.
//
// To change the schema, add a migration at the end; never edit one that already ran somewhere.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * The relational model. The tournament and its competitions are the root: registrations,
 * groups, bracket, matches and program hang from them and are deleted with the tournament.
 * Catalogs and accounts live outside any tournament.
 *
 * What can be derived is not stored as the truth: group tables, qualifiers, ranking and the
 * program's times are computed. A match's sides, state and winner ARE stored, to query them by
 * SQL, but as a copy recomputed on every save from the draw and the results.
 *
 * Keys that change place inside one save (a player's Nr., a group's members, Match IDs after a
 * redraw) are DEFERRABLE: checked at COMMIT, not row by row.
 */
const SCHEMA = `
CREATE TYPE rama           AS ENUM ('Masculino', 'Femenino', 'Mixto');
CREATE TYPE genero         AS ENUM ('F', 'M');
CREATE TYPE puntuacion     AS ENUM ('points', 'sets');
CREATE TYPE tipo_token     AS ENUM ('verify', 'reset');
CREATE TYPE fase_partido   AS ENUM ('grupo', 'llave');
-- bye: one side is an empty position, the other goes through without playing.
CREATE TYPE estado_partido AS ENUM ('pendiente', 'bye', 'listo', 'en_juego', 'terminado');
CREATE TYPE tipo_posicion  AS ENUM ('clasificado', 'bye');
CREATE TYPE tipo_tarjeta   AS ENUM ('A', 'AR1', 'AR2', 'TO');
CREATE TYPE tipo_celda     AS ENUM ('grupo', 'partido', 'ronda');

-- ===== Cuentas =====
CREATE TABLE usuarios (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre        text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
  email         text NOT NULL UNIQUE
                CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  password_hash text NOT NULL,
  verificado    boolean NOT NULL DEFAULT false,
  creado        timestamptz NOT NULL DEFAULT now(),
  actualizado   timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of each token: reading the database doesn't let anyone log in.
CREATE TABLE sesiones (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  usuario_id uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  creada     timestamptz NOT NULL DEFAULT now(),
  expira     timestamptz NOT NULL
);
CREATE INDEX sesiones_usuario ON sesiones (usuario_id);
CREATE INDEX sesiones_expira  ON sesiones (expira);

CREATE TABLE tokens_cuenta (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  usuario_id uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  tipo       tipo_token NOT NULL,
  expira     timestamptz NOT NULL
);
CREATE INDEX tokens_cuenta_usuario ON tokens_cuenta (usuario_id);
CREATE INDEX tokens_cuenta_expira  ON tokens_cuenta (expira);

-- ===== Catálogos =====
CREATE TABLE deportes (
  id         smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo     text NOT NULL UNIQUE,
  nombre     text NOT NULL UNIQUE,
  disponible boolean NOT NULL DEFAULT false
);
CREATE TABLE formatos (
  id         smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo     text NOT NULL UNIQUE,
  nombre     text NOT NULL UNIQUE,
  disponible boolean NOT NULL DEFAULT false
);
CREATE TABLE modalidades (
  id                 smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo             text NOT NULL UNIQUE,
  nombre             text NOT NULL UNIQUE,
  jugadores_por_lado smallint NOT NULL CHECK (jugadores_por_lado BETWEEN 1 AND 10),
  disponible         boolean NOT NULL DEFAULT false
);
CREATE TABLE categorias (
  id         smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deporte_id smallint NOT NULL REFERENCES deportes,
  codigo     text NOT NULL,
  nombre     text NOT NULL,
  edad_max   smallint CHECK (edad_max > 0),          -- NULL = sin límite (Mayores)
  orden      smallint NOT NULL,
  UNIQUE (deporte_id, codigo),
  UNIQUE (deporte_id, nombre)
);

-- ===== Torneo =====
CREATE TABLE torneos (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                   text NOT NULL UNIQUE
                         CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  organizador_id         uuid NOT NULL REFERENCES usuarios,
  nombre                 text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
  deporte_id             smallint NOT NULL REFERENCES deportes,
  formato_id             smallint NOT NULL REFERENCES formatos,
  fecha_inicio           date,
  fecha_fin              date,
  lugar                  text NOT NULL DEFAULT '' CHECK (char_length(lugar) <= 120),
  mesas                  smallint NOT NULL CHECK (mesas BETWEEN 1 AND 100),
  tamano_grupo           smallint NOT NULL CHECK (tamano_grupo BETWEEN 3 AND 6),
  clasificados_por_grupo smallint NOT NULL CHECK (clasificados_por_grupo IN (1, 2)),
  sembrado               boolean NOT NULL,
  puntuacion             puntuacion NOT NULL,
  sets_grupo             smallint NOT NULL CHECK (sets_grupo BETWEEN 1 AND 9 AND sets_grupo % 2 = 1),
  sets_llaves            smallint NOT NULL CHECK (sets_llaves BETWEEN 1 AND 9 AND sets_llaves % 2 = 1),
  puntos_set             smallint NOT NULL CHECK (puntos_set > 0),
  margen_set             smallint NOT NULL CHECK (margen_set > 0),
  puntos_victoria        smallint NOT NULL CHECK (puntos_victoria BETWEEN 0 AND 99),
  puntos_derrota         smallint NOT NULL CHECK (puntos_derrota BETWEEN 0 AND 99),
  puntos_wo              smallint NOT NULL CHECK (puntos_wo BETWEEN 0 AND 99),
  tercer_puesto          boolean NOT NULL,
  minutos_partido        smallint NOT NULL CHECK (minutos_partido BETWEEN 5 AND 480),
  minutos_grupo          smallint NOT NULL CHECK (minutos_grupo BETWEEN 5 AND 480),
  creado                 timestamptz NOT NULL DEFAULT now(),
  actualizado            timestamptz NOT NULL DEFAULT now(),
  CHECK (fecha_fin IS NULL OR fecha_inicio IS NULL OR fecha_fin >= fecha_inicio),
  CHECK (puntos_victoria > puntos_derrota AND puntos_wo <= puntos_derrota)
);
CREATE INDEX torneos_organizador ON torneos (organizador_id);

CREATE TABLE torneo_modalidades (
  torneo_id    uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  modalidad_id smallint NOT NULL REFERENCES modalidades,
  orden        smallint NOT NULL,
  PRIMARY KEY (torneo_id, modalidad_id)
);

-- Each category × division of the tournament ("U19 · Femenino"): it has its own draw.
CREATE TABLE competencias (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id    uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  categoria_id smallint NOT NULL REFERENCES categorias,
  rama         rama NOT NULL,
  orden        smallint NOT NULL,
  codigo       text CHECK (char_length(codigo) BETWEEN 1 AND 8),   -- en la programación
  UNIQUE (torneo_id, categoria_id, rama),
  UNIQUE (id, torneo_id)
);

-- Leagues, clubs or delegations of a tournament. The same name written with other case,
-- accents or spaces is the same delegation (clave), and its code is the delegation's.
CREATE TABLE delegaciones (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  nombre    text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
  clave     text NOT NULL CHECK (clave <> ''),
  codigo    text CHECK (char_length(codigo) BETWEEN 1 AND 10),
  UNIQUE (torneo_id, clave) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (torneo_id, codigo) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (id, torneo_id)
);

-- ===== Inscripciones =====
-- A player in a tournament: the person's data and their participation (a reusable table of
-- people will come when players can be reused between tournaments).
CREATE TABLE inscripciones (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id     uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  numero        integer NOT NULL CHECK (numero > 0),                 -- el Nr.
  nombre        text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
  genero        genero,
  ranking       integer CHECK (ranking >= 0),
  delegacion_id uuid,
  categoria_id  smallint REFERENCES categorias,                      -- su categoría propia
  individual    boolean NOT NULL DEFAULT true,
  pareja_dobles text CHECK (char_length(pareja_dobles) BETWEEN 1 AND 40),
  pareja_mixtos text CHECK (char_length(pareja_mixtos) BETWEEN 1 AND 40),
  equipo        text CHECK (char_length(equipo) BETWEEN 1 AND 40),
  orden         integer NOT NULL,                                    -- lista por ranking
  creado        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (torneo_id, numero) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (id, torneo_id),
  FOREIGN KEY (delegacion_id, torneo_id) REFERENCES delegaciones (id, torneo_id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX inscripciones_delegacion ON inscripciones (delegacion_id);

-- Every category the player plays in: their own and the older ones they sign up for.
CREATE TABLE inscripcion_categorias (
  inscripcion_id uuid NOT NULL REFERENCES inscripciones ON DELETE CASCADE,
  categoria_id   smallint NOT NULL REFERENCES categorias,
  orden          smallint NOT NULL,
  PRIMARY KEY (inscripcion_id, categoria_id)
);

-- ===== Grupos =====
CREATE TABLE grupos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competencia_id  uuid NOT NULL REFERENCES competencias ON DELETE CASCADE,
  numero          smallint NOT NULL CHECK (numero >= 1),             -- orden del sorteo
  nombre          text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 20),
  orden_desempate uuid[],                                            -- sorteo de un empate
  UNIQUE (competencia_id, numero) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (id, competencia_id)
);

CREATE TABLE grupo_integrantes (
  grupo_id       uuid NOT NULL,
  competencia_id uuid NOT NULL,
  posicion       smallint NOT NULL CHECK (posicion BETWEEN 1 AND 6),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (grupo_id, posicion) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (competencia_id, inscripcion_id) DEFERRABLE INITIALLY DEFERRED,  -- un grupo por jugador
  FOREIGN KEY (grupo_id, competencia_id) REFERENCES grupos (id, competencia_id) ON DELETE CASCADE
);
CREATE INDEX grupo_integrantes_inscripcion ON grupo_integrantes (inscripcion_id);

-- ===== Llaves =====
CREATE TABLE cuadros (
  competencia_id uuid PRIMARY KEY REFERENCES competencias ON DELETE CASCADE,
  tamano         smallint NOT NULL
                 CHECK (tamano BETWEEN 2 AND 1024 AND (tamano & (tamano - 1)) = 0),
  avisos         text[] NOT NULL DEFAULT '{}'
);

-- Who takes each position of the bracket: a group's 1st or 2nd, or an empty position (bye).
CREATE TABLE cuadro_posiciones (
  competencia_id uuid NOT NULL REFERENCES cuadros ON DELETE CASCADE,
  posicion       smallint NOT NULL CHECK (posicion >= 1),
  tipo           tipo_posicion NOT NULL,
  grupo_id       uuid,
  puesto         smallint CHECK (puesto IN (1, 2)),
  PRIMARY KEY (competencia_id, posicion),
  UNIQUE (competencia_id, grupo_id, puesto) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (grupo_id, competencia_id) REFERENCES grupos (id, competencia_id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((tipo = 'bye' AND grupo_id IS NULL AND puesto IS NULL)
      OR (tipo = 'clasificado' AND grupo_id IS NOT NULL AND puesto IS NOT NULL))
);
CREATE INDEX cuadro_posiciones_grupo ON cuadro_posiciones (grupo_id);

-- ===== Partidos =====
-- Every match of a draw: a group's (created with the group) and the bracket's (created with
-- it, the match for 3rd place included). What was entered is the truth; sides, state and
-- winner are a copy recomputed on every save.
CREATE TABLE partidos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competencia_id uuid NOT NULL REFERENCES competencias ON DELETE CASCADE,
  fase           fase_partido NOT NULL,
  grupo_id       uuid,
  ronda          smallint CHECK (ronda >= 0),                 -- 0 = primera ronda
  posicion       smallint NOT NULL CHECK (posicion >= 0),     -- orden en el grupo o la ronda
  numero         integer NOT NULL CHECK (numero > 0),         -- Match ID de las planillas
  lado_1         uuid REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  lado_2         uuid REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  estado         estado_partido NOT NULL,
  ganador        smallint CHECK (ganador IN (1, 2)),
  con_resultado  boolean NOT NULL DEFAULT false,
  sets_cargados  smallint CHECK (sets_cargados BETWEEN 0 AND 9),
  ausente        smallint CHECK (ausente IN (1, 2)),          -- W.O.: el que no se presentó
  con_marcador   boolean NOT NULL DEFAULT false,              -- carga 'sets': solo el 3-1
  marcador_1     smallint CHECK (marcador_1 >= 0),
  marcador_2     smallint CHECK (marcador_2 >= 0),
  horario_manual boolean NOT NULL DEFAULT false,              -- el de la grilla se calcula
  fecha          date,
  hora           time,
  mesa           smallint CHECK (mesa BETWEEN 1 AND 100),
  actualizado    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competencia_id, numero) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (grupo_id, competencia_id) REFERENCES grupos (id, competencia_id) ON DELETE CASCADE,
  CHECK ((fase = 'grupo' AND grupo_id IS NOT NULL AND ronda IS NULL)
      OR (fase = 'llave' AND grupo_id IS NULL AND ronda IS NOT NULL)),
  CHECK (lado_1 IS NULL OR lado_2 IS NULL OR lado_1 <> lado_2),
  CHECK (estado IN ('pendiente', 'bye') OR (lado_1 IS NOT NULL AND lado_2 IS NOT NULL)),
  CHECK ((estado = 'terminado') = (ganador IS NOT NULL)),
  CHECK (con_resultado OR (sets_cargados IS NULL AND ausente IS NULL AND NOT con_marcador)),
  CHECK (con_marcador OR (marcador_1 IS NULL AND marcador_2 IS NULL)),
  CHECK (horario_manual OR (fecha IS NULL AND hora IS NULL AND mesa IS NULL))
);
CREATE UNIQUE INDEX partidos_de_grupo ON partidos (grupo_id, posicion) WHERE fase = 'grupo';
CREATE UNIQUE INDEX partidos_de_llave ON partidos (competencia_id, ronda, posicion)
  WHERE fase = 'llave';
CREATE INDEX partidos_estado ON partidos (competencia_id, estado);
CREATE INDEX partidos_lado_1 ON partidos (lado_1);
CREATE INDEX partidos_lado_2 ON partidos (lado_2);
CREATE INDEX partidos_horario ON partidos (fecha, hora, mesa) WHERE horario_manual;

-- Points of each set (only the sets with something entered).
CREATE TABLE sets (
  partido_id uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  numero     smallint NOT NULL CHECK (numero BETWEEN 1 AND 9),
  puntos_1   smallint CHECK (puntos_1 >= 0),
  puntos_2   smallint CHECK (puntos_2 >= 0),
  PRIMARY KEY (partido_id, numero),
  CHECK (puntos_1 IS NOT NULL OR puntos_2 IS NOT NULL)
);

-- Cards (A, AR1, AR2) and time-out (TO, one per side and match), in the order given.
CREATE TABLE tarjetas (
  partido_id uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  lado       smallint NOT NULL CHECK (lado IN (1, 2)),
  orden      smallint NOT NULL CHECK (orden >= 1),
  tipo       tipo_tarjeta NOT NULL,
  razon      text CHECK (char_length(razon) BETWEEN 1 AND 200),
  PRIMARY KEY (partido_id, lado, orden),
  CHECK (tipo <> 'TO' OR razon IS NULL)
);
CREATE UNIQUE INDEX tarjetas_un_tiempo_fuera ON tarjetas (partido_id, lado) WHERE tipo = 'TO';

-- ===== Programación =====
-- One grid for the whole event: days × time rows × tables. A cell holds a whole group, one
-- group match or a knockout round (the round's matches fill its cells in order); it names the
-- group by its number, as the draw can be redone after the program is made.
CREATE TABLE programa_dias (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  clave     text NOT NULL CHECK (char_length(clave) BETWEEN 1 AND 40),  -- id en la app
  orden     smallint NOT NULL,
  fecha     date NOT NULL,
  UNIQUE (torneo_id, clave),
  UNIQUE (torneo_id, fecha) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE programa_filas (
  id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dia_id uuid NOT NULL REFERENCES programa_dias ON DELETE CASCADE,
  clave  text NOT NULL CHECK (char_length(clave) BETWEEN 1 AND 40),
  orden  smallint NOT NULL,
  inicio time NOT NULL,
  fin    time,
  pausa  text CHECK (char_length(pausa) BETWEEN 1 AND 60),          -- NULL = fila de juego
  UNIQUE (dia_id, clave),
  CHECK (fin IS NULL OR fin > inicio)
);

CREATE TABLE programa_celdas (
  fila_id          uuid NOT NULL REFERENCES programa_filas ON DELETE CASCADE,
  mesa             smallint NOT NULL CHECK (mesa BETWEEN 1 AND 100),
  tipo             tipo_celda NOT NULL,
  competencia_id   uuid NOT NULL REFERENCES competencias ON DELETE CASCADE,
  grupo_numero     smallint CHECK (grupo_numero >= 1),
  partido_posicion smallint CHECK (partido_posicion >= 0),
  ronda_jugadores  smallint CHECK (ronda_jugadores BETWEEN 2 AND 1024),
  tercer_puesto    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (fila_id, mesa),
  CHECK ((tipo = 'grupo' AND grupo_numero IS NOT NULL AND partido_posicion IS NULL
          AND ronda_jugadores IS NULL)
      OR (tipo = 'partido' AND grupo_numero IS NOT NULL AND partido_posicion IS NOT NULL
          AND ronda_jugadores IS NULL)
      OR (tipo = 'ronda' AND ronda_jugadores IS NOT NULL AND grupo_numero IS NULL
          AND partido_posicion IS NULL)),
  CHECK (NOT tercer_puesto OR (tipo = 'ronda' AND ronda_jugadores = 2))
);
CREATE INDEX programa_celdas_competencia ON programa_celdas (competencia_id);

-- ===== Auditoría =====
-- Who changed what and when. No FK to the tournament: the trail outlives it.
CREATE TABLE eventos (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  torneo_id  uuid NOT NULL,
  usuario_id uuid REFERENCES usuarios ON DELETE SET NULL,
  entidad    text NOT NULL,                  -- 'partido', 'torneo'…
  entidad_id uuid,
  accion     text NOT NULL,                  -- 'resultado', 'horario', 'tarjetas', 'borrado'…
  antes      jsonb,
  despues    jsonb,
  fecha      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX eventos_torneo ON eventos (torneo_id, fecha DESC);

-- ===== actualizado automático =====
CREATE FUNCTION tocar_actualizado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.actualizado := now(); RETURN NEW; END $$;
CREATE TRIGGER usuarios_actualizado BEFORE UPDATE ON usuarios
  FOR EACH ROW EXECUTE FUNCTION tocar_actualizado();
CREATE TRIGGER torneos_actualizado BEFORE UPDATE ON torneos
  FOR EACH ROW EXECUTE FUNCTION tocar_actualizado();
CREATE TRIGGER partidos_actualizado BEFORE UPDATE ON partidos
  FOR EACH ROW EXECUTE FUNCTION tocar_actualizado();

-- ===== Catálogos iniciales =====
INSERT INTO deportes (codigo, nombre, disponible) VALUES
  ('tenis-de-mesa', 'Tenis de mesa', true), ('futbol', 'Fútbol', false),
  ('baloncesto', 'Baloncesto', false), ('voleibol', 'Voleibol', false);
INSERT INTO formatos (codigo, nombre, disponible) VALUES
  ('grupos-eliminacion', 'Grupos + eliminación', true),
  ('eliminacion-directa', 'Eliminación directa', false),
  ('todos-contra-todos', 'Todos contra todos', false);
INSERT INTO modalidades (codigo, nombre, jugadores_por_lado, disponible) VALUES
  ('individual', 'Individual', 1, true), ('dobles', 'Dobles', 2, false),
  ('dobles-mixtos', 'Dobles mixtos', 2, false), ('equipos', 'Equipos', 3, false);
INSERT INTO categorias (deporte_id, codigo, nombre, edad_max, orden)
SELECT d.id, c.codigo, c.nombre, c.edad_max, c.orden
FROM deportes d, (VALUES ('sub-11', 'Sub 11', 11, 1), ('sub-13', 'Sub 13', 13, 2),
  ('sub-15', 'Sub 15', 15, 3), ('sub-19', 'Sub 19', 19, 4), ('sub-21', 'Sub 21', 21, 5),
  ('mayores', 'Mayores', NULL, 6)) AS c (codigo, nombre, edad_max, orden)
WHERE d.codigo = 'tenis-de-mesa';
`;

/** RLS on every table, the migrations' own included. Run after every migration. */
const ROW_SECURITY = `
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
`;

/**
 * The attempt limits (logging in, signing up, asking for a link), shared by every backend: one
 * row per action and client, only the hash of its key (it carries the IP and the email).
 */
const ATTEMPTS = `
CREATE TABLE intentos (
  clave    text PRIMARY KEY CHECK (clave ~ '^[0-9a-f]{64}$'),
  cantidad integer NOT NULL CHECK (cantidad >= 1),
  reinicia timestamptz NOT NULL                       -- cuando la cuenta vuelve a cero
);
CREATE INDEX intentos_reinicia ON intentos (reinicia);
`;

/**
 * Modalities: a competition is a category × division of a modality (Individual, Dobles, Dobles
 * mixtos), and doubles are played by pairs of registered players, straight in the bracket (no
 * groups): a bracket position and a match side can be a pair.
 */
const PAIRS = `
-- The tournament's divisions are a setting of their own: Dobles mixtos is always "Mixto".
ALTER TABLE torneos ADD COLUMN ramas rama[];
UPDATE torneos t SET ramas = coalesce(
  (SELECT array_agg(r.rama ORDER BY r.primera)
   FROM (SELECT rama, min(orden) AS primera FROM competencias
         WHERE torneo_id = t.id GROUP BY rama) r),
  '{}');
ALTER TABLE torneos ALTER COLUMN ramas SET NOT NULL;
ALTER TABLE torneos ADD CONSTRAINT torneos_ramas_check CHECK (cardinality(ramas) <= 3);

-- Every competition so far is Individual; it belongs to one of the tournament's modalities.
ALTER TABLE competencias ADD COLUMN modalidad_id smallint;
UPDATE competencias SET modalidad_id = (SELECT id FROM modalidades WHERE codigo = 'individual');
INSERT INTO torneo_modalidades (torneo_id, modalidad_id, orden)
  SELECT DISTINCT c.torneo_id, c.modalidad_id,
         (SELECT count(*) FROM torneo_modalidades m WHERE m.torneo_id = c.torneo_id)
  FROM competencias c
  ON CONFLICT DO NOTHING;
ALTER TABLE competencias ALTER COLUMN modalidad_id SET NOT NULL;
ALTER TABLE competencias ADD CONSTRAINT competencias_modalidad_fkey
  FOREIGN KEY (torneo_id, modalidad_id) REFERENCES torneo_modalidades (torneo_id, modalidad_id)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE competencias DROP CONSTRAINT competencias_torneo_id_categoria_id_rama_key;
ALTER TABLE competencias ADD CONSTRAINT competencias_unica
  UNIQUE (torneo_id, modalidad_id, categoria_id, rama);

-- ===== Parejas =====
-- Two registered players who play doubles or mixed doubles together, in one category (the
-- older of the two players' own ones).
CREATE TABLE parejas (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id    uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  modalidad_id smallint NOT NULL REFERENCES modalidades,
  categoria_id smallint NOT NULL REFERENCES categorias,
  etiqueta     text CHECK (char_length(etiqueta) BETWEEN 1 AND 40),   -- DM1; NULL = a mano
  orden        integer NOT NULL,
  UNIQUE (id, modalidad_id)
);
CREATE INDEX parejas_torneo ON parejas (torneo_id);

-- A player is in one pair per modality at most (one of doubles, one of mixed doubles).
CREATE TABLE pareja_integrantes (
  pareja_id      uuid NOT NULL,
  modalidad_id   smallint NOT NULL,
  posicion       smallint NOT NULL CHECK (posicion IN (1, 2)),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (pareja_id, posicion),
  UNIQUE (modalidad_id, inscripcion_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (pareja_id, modalidad_id) REFERENCES parejas (id, modalidad_id) ON DELETE CASCADE
);
CREATE INDEX pareja_integrantes_inscripcion ON pareja_integrantes (inscripcion_id);

-- ===== A pair in the bracket =====
-- The position's check names the old type's values: it goes first and comes back after.
DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'cuadro_posiciones'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%clasificado%' LOOP
    EXECUTE format('ALTER TABLE cuadro_posiciones DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
CREATE TYPE tipo_posicion_v2 AS ENUM ('clasificado', 'bye', 'pareja');
ALTER TABLE cuadro_posiciones
  ALTER COLUMN tipo TYPE tipo_posicion_v2 USING tipo::text::tipo_posicion_v2;
DROP TYPE tipo_posicion;
ALTER TYPE tipo_posicion_v2 RENAME TO tipo_posicion;
ALTER TABLE cuadro_posiciones ADD COLUMN pareja_id uuid
  REFERENCES parejas DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE cuadro_posiciones ADD CONSTRAINT cuadro_posiciones_tipo_check CHECK (
     (tipo = 'bye' AND grupo_id IS NULL AND puesto IS NULL AND pareja_id IS NULL)
  OR (tipo = 'clasificado' AND grupo_id IS NOT NULL AND puesto IS NOT NULL AND pareja_id IS NULL)
  OR (tipo = 'pareja' AND pareja_id IS NOT NULL AND grupo_id IS NULL AND puesto IS NULL));
ALTER TABLE cuadro_posiciones ADD CONSTRAINT cuadro_posiciones_pareja_unica
  UNIQUE (competencia_id, pareja_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX cuadro_posiciones_pareja ON cuadro_posiciones (pareja_id);

-- ===== A pair on a side of a match =====
-- Each side is a player (lado_1/lado_2) or a pair (pareja_1/pareja_2), never both.
DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'partidos'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%lado_1 IS NOT NULL%' LOOP
    EXECUTE format('ALTER TABLE partidos DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE partidos
  ADD COLUMN pareja_1 uuid REFERENCES parejas DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN pareja_2 uuid REFERENCES parejas DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT partidos_lado_1_uno CHECK (lado_1 IS NULL OR pareja_1 IS NULL),
  ADD CONSTRAINT partidos_lado_2_uno CHECK (lado_2 IS NULL OR pareja_2 IS NULL),
  ADD CONSTRAINT partidos_parejas_distintas
    CHECK (pareja_1 IS NULL OR pareja_2 IS NULL OR pareja_1 <> pareja_2),
  ADD CONSTRAINT partidos_lados_listos CHECK (
    estado IN ('pendiente', 'bye')
    OR (num_nonnulls(lado_1, pareja_1) = 1 AND num_nonnulls(lado_2, pareja_2) = 1));
CREATE INDEX partidos_pareja_1 ON partidos (pareja_1);
CREATE INDEX partidos_pareja_2 ON partidos (pareja_2);
`;

/** Doubles and mixed doubles can be chosen: their pairs and brackets are ready. */
const DOUBLES_AVAILABLE = `
UPDATE modalidades SET disponible = true WHERE codigo IN ('dobles', 'dobles-mixtos');
`;

/**
 * Equipos: teams of 2 to 4 registered players play groups and a bracket, like Individual, and
 * each match between two teams is an encounter: the lineup each captain hands in (A, B, C /
 * X, Y, Z, and later who plays the doubles) and up to 5 matches, each with its sets and cards.
 */
const TEAMS = `
CREATE TYPE sistema_equipos AS ENUM ('olimpico', 'olimpico-modificado', 'corbillon');
ALTER TABLE torneos ADD COLUMN sistema_equipos sistema_equipos NOT NULL DEFAULT 'olimpico';

-- ===== Equipos =====
-- Players of a tournament who play the team event together, in one category (the older of
-- their players' own ones). The name is a copy, recomputed on every save (the delegation's,
-- numbered when it has more than one team in a competition).
CREATE TABLE equipos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id    uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  categoria_id smallint NOT NULL REFERENCES categorias,
  etiqueta     text CHECK (char_length(etiqueta) BETWEEN 1 AND 40),   -- columna TEAM; NULL = a mano
  nombre       text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 250),
  orden        integer NOT NULL
);
CREATE INDEX equipos_torneo ON equipos (torneo_id);

-- A player is in one team at most.
CREATE TABLE equipo_integrantes (
  equipo_id      uuid NOT NULL REFERENCES equipos ON DELETE CASCADE,
  posicion       smallint NOT NULL CHECK (posicion BETWEEN 1 AND 4),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (equipo_id, posicion) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (inscripcion_id) DEFERRABLE INITIALLY DEFERRED
);

-- ===== A team in a group =====
-- Each member of a group is a player or a team, never both.
ALTER TABLE grupo_integrantes ALTER COLUMN inscripcion_id DROP NOT NULL;
ALTER TABLE grupo_integrantes
  ADD COLUMN equipo_id uuid REFERENCES equipos DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT grupo_integrantes_uno CHECK (num_nonnulls(inscripcion_id, equipo_id) = 1),
  ADD CONSTRAINT grupo_integrantes_equipo_unico
    UNIQUE (competencia_id, equipo_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX grupo_integrantes_equipo ON grupo_integrantes (equipo_id);

-- ===== A team on a side of a match =====
-- Each side is a player (lado_*), a pair (pareja_*) or a team (equipo_*), only one.
ALTER TABLE partidos
  DROP CONSTRAINT partidos_lado_1_uno,
  DROP CONSTRAINT partidos_lado_2_uno,
  DROP CONSTRAINT partidos_lados_listos,
  ADD COLUMN equipo_1 uuid REFERENCES equipos DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN equipo_2 uuid REFERENCES equipos DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT partidos_lado_1_uno CHECK (num_nonnulls(lado_1, pareja_1, equipo_1) <= 1),
  ADD CONSTRAINT partidos_lado_2_uno CHECK (num_nonnulls(lado_2, pareja_2, equipo_2) <= 1),
  ADD CONSTRAINT partidos_equipos_distintos
    CHECK (equipo_1 IS NULL OR equipo_2 IS NULL OR equipo_1 <> equipo_2),
  ADD CONSTRAINT partidos_lados_listos CHECK (
    estado IN ('pendiente', 'bye')
    OR (num_nonnulls(lado_1, pareja_1, equipo_1) = 1
        AND num_nonnulls(lado_2, pareja_2, equipo_2) = 1));
CREATE INDEX partidos_equipo_1 ON partidos (equipo_1);
CREATE INDEX partidos_equipo_2 ON partidos (equipo_2);

-- ===== Encounters =====
-- The lineup of each side of an encounter: who plays at A, B, C (side 1) or X, Y, Z (side 2).
CREATE TABLE alineaciones (
  partido_id     uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  lado           smallint NOT NULL CHECK (lado IN (1, 2)),
  posicion       smallint NOT NULL CHECK (posicion BETWEEN 1 AND 3),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (partido_id, lado, posicion),
  UNIQUE (partido_id, inscripcion_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX alineaciones_inscripcion ON alineaciones (inscripcion_id);

-- Who plays the doubles of each side (told when they play).
CREATE TABLE alineacion_dobles (
  partido_id     uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  lado           smallint NOT NULL CHECK (lado IN (1, 2)),
  orden          smallint NOT NULL CHECK (orden IN (1, 2)),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (partido_id, lado, orden),
  UNIQUE (partido_id, lado, inscripcion_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX alineacion_dobles_inscripcion ON alineacion_dobles (inscripcion_id);

-- Each match of an encounter that has something entered (as a match: sets, W.O., score).
CREATE TABLE juegos (
  partido_id    uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  numero        smallint NOT NULL CHECK (numero BETWEEN 1 AND 5),
  sets_cargados smallint NOT NULL CHECK (sets_cargados BETWEEN 0 AND 9),
  ausente       smallint CHECK (ausente IN (1, 2)),
  con_marcador  boolean NOT NULL DEFAULT false,
  marcador_1    smallint CHECK (marcador_1 >= 0),
  marcador_2    smallint CHECK (marcador_2 >= 0),
  PRIMARY KEY (partido_id, numero),
  CHECK (con_marcador OR (marcador_1 IS NULL AND marcador_2 IS NULL))
);

CREATE TABLE juego_sets (
  partido_id uuid NOT NULL,
  juego      smallint NOT NULL,
  numero     smallint NOT NULL CHECK (numero BETWEEN 1 AND 9),
  puntos_1   smallint CHECK (puntos_1 >= 0),
  puntos_2   smallint CHECK (puntos_2 >= 0),
  PRIMARY KEY (partido_id, juego, numero),
  FOREIGN KEY (partido_id, juego) REFERENCES juegos ON DELETE CASCADE,
  CHECK (puntos_1 IS NOT NULL OR puntos_2 IS NOT NULL)
);

-- Cards and time-out of each match of an encounter (as tarjetas, per match).
CREATE TABLE juego_tarjetas (
  partido_id uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  juego      smallint NOT NULL CHECK (juego BETWEEN 1 AND 5),
  lado       smallint NOT NULL CHECK (lado IN (1, 2)),
  orden      smallint NOT NULL CHECK (orden >= 1),
  tipo       tipo_tarjeta NOT NULL,
  razon      text CHECK (char_length(razon) BETWEEN 1 AND 200),
  PRIMARY KEY (partido_id, juego, lado, orden),
  CHECK (tipo <> 'TO' OR razon IS NULL)
);
CREATE UNIQUE INDEX juego_tarjetas_un_tiempo_fuera ON juego_tarjetas (partido_id, juego, lado)
  WHERE tipo = 'TO';

UPDATE modalidades SET disponible = true WHERE codigo = 'equipos';
`;

/** Equipos: a row of the program with encounters lasts its own time (an encounter, 90'). */
const ENCOUNTER_MINUTES = `
ALTER TABLE torneos ADD COLUMN minutos_encuentro smallint NOT NULL DEFAULT 90
  CHECK (minutos_encuentro BETWEEN 5 AND 480);
`;

/**
 * Equipos with 1 or 2 teams play the final directly, without groups: a position of the
 * bracket can hold a team (as the pairs' brackets hold pairs).
 */
const DIRECT_TEAMS = `
ALTER TABLE cuadro_posiciones DROP CONSTRAINT cuadro_posiciones_tipo_check;
CREATE TYPE tipo_posicion_v3 AS ENUM ('clasificado', 'bye', 'pareja', 'equipo');
ALTER TABLE cuadro_posiciones
  ALTER COLUMN tipo TYPE tipo_posicion_v3 USING tipo::text::tipo_posicion_v3;
DROP TYPE tipo_posicion;
ALTER TYPE tipo_posicion_v3 RENAME TO tipo_posicion;
ALTER TABLE cuadro_posiciones ADD COLUMN equipo_id uuid
  REFERENCES equipos DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE cuadro_posiciones ADD CONSTRAINT cuadro_posiciones_tipo_check CHECK (
     (tipo = 'bye' AND grupo_id IS NULL AND puesto IS NULL AND pareja_id IS NULL
        AND equipo_id IS NULL)
  OR (tipo = 'clasificado' AND grupo_id IS NOT NULL AND puesto IS NOT NULL
        AND pareja_id IS NULL AND equipo_id IS NULL)
  OR (tipo = 'pareja' AND pareja_id IS NOT NULL AND grupo_id IS NULL AND puesto IS NULL
        AND equipo_id IS NULL)
  OR (tipo = 'equipo' AND equipo_id IS NOT NULL AND grupo_id IS NULL AND puesto IS NULL
        AND pareja_id IS NULL));
ALTER TABLE cuadro_posiciones ADD CONSTRAINT cuadro_posiciones_equipo_unico
  UNIQUE (competencia_id, equipo_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX cuadro_posiciones_equipo ON cuadro_posiciones (equipo_id);
`;

/**
 * Copa olímpica: who plays «A o B» (side 1, match 4) and «X o Y» (side 2, match 5) is entered by
 * the referee, like the doubles (it was the one of A/B who didn't play the doubles). The
 * encounters already entered keep that one.
 */
const ENCOUNTER_CHOICE = `
CREATE TABLE alineacion_eleccion (
  partido_id     uuid NOT NULL REFERENCES partidos ON DELETE CASCADE,
  lado           smallint NOT NULL CHECK (lado IN (1, 2)),
  inscripcion_id uuid NOT NULL REFERENCES inscripciones DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (partido_id, lado)
);
CREATE INDEX alineacion_eleccion_inscripcion ON alineacion_eleccion (inscripcion_id);

INSERT INTO alineacion_eleccion (partido_id, lado, inscripcion_id)
SELECT a.partido_id, a.lado, a.inscripcion_id
FROM alineaciones a
JOIN partidos p ON p.id = a.partido_id
JOIN competencias c ON c.id = p.competencia_id
JOIN torneos t ON t.id = c.torneo_id
WHERE t.sistema_equipos = 'olimpico'
  AND a.posicion IN (1, 2)
  AND EXISTS (SELECT 1 FROM alineacion_dobles d
              WHERE d.partido_id = a.partido_id AND d.lado = a.lado)
  AND NOT EXISTS (SELECT 1 FROM alineacion_dobles d
                  WHERE d.partido_id = a.partido_id AND d.lado = a.lado
                    AND d.inscripcion_id = a.inscripcion_id);
`;

/**
 * The toss on the lineup sheet tells which team of an encounter is ABC (and which XYZ): until
 * now it was always the first one, so the encounters already entered keep it so.
 */
const ENCOUNTER_TOSS = `
CREATE TABLE encuentro_sorteo (
  partido_id uuid PRIMARY KEY REFERENCES partidos ON DELETE CASCADE,
  lado_abc   smallint NOT NULL CHECK (lado_abc IN (1, 2))
);

INSERT INTO encuentro_sorteo (partido_id, lado_abc)
SELECT partido_id, 1 FROM alineaciones
UNION SELECT partido_id, 1 FROM alineacion_dobles
UNION SELECT partido_id, 1 FROM alineacion_eleccion;
`;

/**
 * Equipos: an encounter lasts 2 hours by default (those still at the old 90' take it), and
 * their groups are programmed encounter by encounter, never whole (those cells go).
 */
const ENCOUNTER_BY_ENCOUNTER = `
ALTER TABLE torneos ALTER COLUMN minutos_encuentro SET DEFAULT 120;
UPDATE torneos SET minutos_encuentro = 120 WHERE minutos_encuentro = 90;

DELETE FROM programa_celdas c
USING competencias co JOIN modalidades m ON m.id = co.modalidad_id
WHERE c.competencia_id = co.id AND c.tipo = 'grupo' AND m.codigo = 'equipos';
`;

/**
 * «Grupos sucesivos»: Individual plays rounds of groups (the 1st and 2nd of each go on to the
 * next round) until a final group. Every group belongs to a round (1 = the draw's): numbers go
 * on across rounds (the program and the Match IDs keep naming a group by its number), and a
 * player is in one group per round.
 */
const GROUP_ROUNDS = `
INSERT INTO formatos (codigo, nombre, disponible) VALUES
  ('grupos-sucesivos', 'Grupos sucesivos', true);

ALTER TABLE grupos ADD COLUMN ronda smallint NOT NULL DEFAULT 1 CHECK (ronda >= 1);
ALTER TABLE grupos ADD CONSTRAINT grupos_ronda_unico UNIQUE (id, competencia_id, ronda);

ALTER TABLE grupo_integrantes ADD COLUMN ronda smallint NOT NULL DEFAULT 1;
ALTER TABLE grupo_integrantes
  DROP CONSTRAINT grupo_integrantes_competencia_id_inscripcion_id_key,
  DROP CONSTRAINT grupo_integrantes_equipo_unico,
  ADD CONSTRAINT grupo_integrantes_ronda_fkey FOREIGN KEY (grupo_id, competencia_id, ronda)
    REFERENCES grupos (id, competencia_id, ronda) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT grupo_integrantes_un_grupo_por_ronda
    UNIQUE (competencia_id, ronda, inscripcion_id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT grupo_integrantes_equipo_unico
    UNIQUE (competencia_id, ronda, equipo_id) DEFERRABLE INITIALLY DEFERRED;
`;

/**
 * «Mi perfil»: each tournament keeps how many matches it has played and whether it is over,
 * written on every save with the rules of the tournament's own view, so the account's summary
 * is one query instead of every tournament read whole. NULL until worked out (on start).
 */
const TOURNAMENT_SUMMARY = `
ALTER TABLE torneos
  ADD COLUMN partidos_jugados integer CHECK (partidos_jugados >= 0),
  ADD COLUMN terminado boolean;
`;

/**
 * The age categories are named the international way: "U11", "U13"… instead of "Sub 11".
 * Tournaments point at the catalog's ids, so every one, old ones included, shows the new names.
 */
const U_CATEGORIES = `
UPDATE categorias SET nombre = 'U' || edad_max WHERE codigo LIKE 'sub-%' AND edad_max IS NOT NULL;
`;

/** A league's code takes up to 20 letters ("INDEPENDIENTE" as its own code), not 10. */
const LONGER_CODES = `
ALTER TABLE delegaciones
  DROP CONSTRAINT IF EXISTS delegaciones_codigo_check,
  ADD CONSTRAINT delegaciones_codigo_check CHECK (char_length(codigo) BETWEEN 1 AND 20);
`;

/**
 * «Libre» (libre integrado): the adults' category where men and women play together, apart
 * from Mayores (men and women apart). Individual only; it counts as old as Mayores.
 */
const FREE_CATEGORY = `
INSERT INTO categorias (deporte_id, codigo, nombre, edad_max, orden)
SELECT id, 'libre', 'Libre', NULL, 7 FROM deportes WHERE codigo = 'tenis-de-mesa'
ON CONFLICT DO NOTHING;
`;

/**
 * Supabase's public roles (anon, authenticated: its REST API, with the public key) can't touch
 * any table, not only RLS without policies: their grants go, those of the tables to come too
 * (the default privileges of the role that migrates). Only where those roles exist (Supabase);
 * elsewhere nothing changes. And the trigger's function runs with a fixed search_path.
 */
const NO_PUBLIC_ROLES = `
DO $$ DECLARE r text; s text := current_schema(); BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', s, r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM %I', s, r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', s, r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM %I', s, r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM %I', s, r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM %I', s, r);
    END IF;
  END LOOP;
END $$;
ALTER FUNCTION tocar_actualizado() SET search_path = '';
`;

/**
 * The live scoreboards of the broadcast (Transmisión), apart from the tournament's results:
 * they never change them. One scoreboard per table that is streamed, with a public code (the
 * overlay's and the public page's URL, the same for every match of that table). Its matches go
 * one after another (the last one is on air); each one is its sides as shown (names written
 * when it was loaded: from the tournament or by hand), its rules and who served first, plus its
 * events in order (a point, a correction of the set's score, a card, a W.O.): the score is
 * worked out from them (domain/liveScore.ts), and undoing is deleting the last one.
 *
 * The broadcast is run by other accounts than the organizer's: the organizer shares the
 * tournament with them by a link of its own (not the public one), and whoever opens it logged
 * in becomes one of its broadcasters. They score the streamed tables; they can't change the
 * tournament. The link can be renewed or taken away, and each broadcaster removed.
 */
const LIVE_SCOREBOARDS = `
CREATE TYPE tipo_evento_vivo AS ENUM ('punto', 'ajuste', 'tarjeta', 'wo');

CREATE TABLE transmision_enlaces (
  torneo_id uuid PRIMARY KEY REFERENCES torneos ON DELETE CASCADE,
  codigo    text NOT NULL UNIQUE CHECK (codigo ~ '^[A-Za-z0-9_-]{16,64}$'),
  creado    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE transmisores (
  torneo_id  uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  desde      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (torneo_id, usuario_id)
);
CREATE INDEX transmisores_usuario ON transmisores (usuario_id);

CREATE TABLE marcadores (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id uuid NOT NULL REFERENCES torneos ON DELETE CASCADE,
  mesa      smallint NOT NULL CHECK (mesa BETWEEN 1 AND 100),
  codigo    text NOT NULL UNIQUE CHECK (codigo ~ '^[A-Za-z0-9_-]{16,64}$'),
  creado    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (torneo_id, mesa)
);

CREATE TABLE marcador_partidos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marcador_id uuid NOT NULL REFERENCES marcadores ON DELETE CASCADE,
  orden       integer NOT NULL CHECK (orden >= 1),
  -- The tournament's match it shows (null: written by hand).
  referencia  text CHECK (char_length(referencia) BETWEEN 1 AND 200),
  competencia text NOT NULL DEFAULT '' CHECK (char_length(competencia) <= 120),
  fase        text NOT NULL DEFAULT '' CHECK (char_length(fase) <= 120),
  jugadores_a text[] NOT NULL CHECK (cardinality(jugadores_a) BETWEEN 1 AND 2),
  jugadores_b text[] NOT NULL CHECK (cardinality(jugadores_b) = cardinality(jugadores_a)),
  -- A match of an encounter between teams: the matches of one encounter share its key.
  encuentro   text CHECK (char_length(encuentro) BETWEEN 1 AND 200),
  equipos     text[] CHECK (cardinality(equipos) = 2),
  mejor_de    smallint NOT NULL CHECK (mejor_de BETWEEN 1 AND 9 AND mejor_de % 2 = 1),
  puntos_set  smallint NOT NULL CHECK (puntos_set > 0),
  margen_set  smallint NOT NULL CHECK (margen_set > 0),
  -- Who serves first (null until the referee picks): the side, and in doubles which player
  -- of it serves and which of the other side receives.
  saca        smallint CHECK (saca IN (0, 1)),
  sacador     smallint NOT NULL DEFAULT 0 CHECK (sacador IN (0, 1)),
  receptor    smallint NOT NULL DEFAULT 0 CHECK (receptor IN (0, 1)),
  creado      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (marcador_id, orden),
  CHECK ((encuentro IS NULL) = (equipos IS NULL))
);

CREATE TABLE marcador_eventos (
  partido_id uuid NOT NULL REFERENCES marcador_partidos ON DELETE CASCADE,
  orden      integer NOT NULL CHECK (orden >= 1),
  tipo       tipo_evento_vivo NOT NULL,
  lado       smallint CHECK (lado IN (0, 1)),
  tarjeta    tipo_tarjeta,
  puntos     smallint[] CHECK (cardinality(puntos) = 2),
  creado     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (partido_id, orden),
  CHECK ((tipo = 'ajuste') = (lado IS NULL)),
  CHECK ((tipo = 'ajuste') = (puntos IS NOT NULL)),
  CHECK ((tipo = 'tarjeta') = (tarjeta IS NOT NULL))
);
`;

/**
 * Each streamed table's YouTube broadcast, set by whoever runs it: the video's id (the public
 * page embeds it; null: not given yet).
 */
const TABLE_STREAMS = `
ALTER TABLE marcadores ADD COLUMN youtube text CHECK (youtube ~ '^[A-Za-z0-9_-]{11}$');
`;

/**
 * The delegation of each side of a scoreboard's match ("ANT", "ANT / BOG" for a pair of two
 * leagues), shown next to the names on air where a flag would go; '' for a side without one.
 */
const LIVE_DELEGATIONS = `
ALTER TABLE marcador_partidos ADD COLUMN delegaciones text[]
  CHECK (cardinality(delegaciones) = 2 AND char_length(delegaciones[1]) <= 40
         AND char_length(delegaciones[2]) <= 40);
`;

/**
 * A won set stays on the scoreboard as it ended until the referee starts the next one: that
 * event (its side: who won the set) counts it.
 */
const LIVE_NEXT_SET = `
ALTER TYPE tipo_evento_vivo ADD VALUE IF NOT EXISTS 'siguiente_set';
`;

/**
 * Each table's referee link: whoever opens it (the tablet or phone at the table, no login)
 * scores that table's match and nothing else. The tables already open get one.
 */
const REFEREE_LINKS = `
ALTER TABLE marcadores ADD COLUMN codigo_arbitro text;
UPDATE marcadores SET codigo_arbitro = replace(gen_random_uuid()::text, '-', '');
ALTER TABLE marcadores
  ALTER COLUMN codigo_arbitro SET NOT NULL,
  ADD CONSTRAINT marcadores_codigo_arbitro_key UNIQUE (codigo_arbitro),
  ADD CONSTRAINT marcadores_codigo_arbitro_check CHECK (codigo_arbitro ~ '^[A-Za-z0-9_-]{16,64}$');
`;

/**
 * «Todos contra todos» is played: Individual is one group with every player, so a group can
 * have up to 20 (its positions 1-20).
 */
const ROUND_ROBIN = `
UPDATE formatos SET disponible = true WHERE codigo = 'todos-contra-todos';
ALTER TABLE grupo_integrantes
  DROP CONSTRAINT grupo_integrantes_posicion_check,
  ADD CONSTRAINT grupo_integrantes_posicion_check CHECK (posicion BETWEEN 1 AND 20);
`;

// The proof of the account's authorization (Ley 1581 de 2012, Decreto 1377 de 2013, art. 8):
// which version of the terms and the privacy policy it accepted on signing up, and when. Null in
// the accounts made before (and in the fixed ones, which are the platform's own).
const TERMS_ACCEPTED = `
ALTER TABLE usuarios
  ADD COLUMN terminos_version   text CHECK (char_length(terminos_version) BETWEEN 1 AND 20),
  ADD COLUMN terminos_aceptados timestamptz,
  ADD CONSTRAINT usuarios_terminos_check
    CHECK ((terminos_version IS NULL) = (terminos_aceptados IS NULL));
`;

/**
 * The match each table has on air (null: none). It used to be always the last one loaded, so a
 * match taken off brought back the one before, already finished; now the others are the table's
 * played matches («Terminados»), and one goes back on air only when asked (to fix its score).
 */
const LIVE_ON_AIR = `
ALTER TABLE marcadores ADD COLUMN al_aire uuid REFERENCES marcador_partidos ON DELETE SET NULL;
UPDATE marcadores SET al_aire = (
  SELECT p.id FROM marcador_partidos p WHERE p.marcador_id = marcadores.id
  ORDER BY p.orden DESC LIMIT 1
);
`;

/**
 * Doubles: in each set after the first, the pair due to serve chooses which of the two serves
 * first (before the set's first point). That event's «lado» is the chosen player (0 or 1).
 */
const LIVE_SET_SERVER = `
ALTER TYPE tipo_evento_vivo ADD VALUE IF NOT EXISTS 'saque';
`;

/**
 * A closed set corrected later (touched on the referee's sets table): which set (0 the first)
 * and its score as it should be («puntos»; no «lado», like a correction of the set played). The
 * checks that only a correction («ajuste») has points are replaced; the new value can't be
 * named in this same transaction, so they don't name it: points go without a side, and a
 * correction is the one with points and no set.
 */
const LIVE_SET_FIX = `
ALTER TYPE tipo_evento_vivo ADD VALUE IF NOT EXISTS 'corregir_set';
ALTER TABLE marcador_eventos ADD COLUMN set_numero smallint CHECK (set_numero BETWEEN 0 AND 14);
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'marcador_eventos'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%ajuste%'
  LOOP
    EXECUTE format('ALTER TABLE marcador_eventos DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE marcador_eventos
  ADD CONSTRAINT marcador_eventos_puntos_sin_lado CHECK ((lado IS NULL) = (puntos IS NOT NULL)),
  ADD CONSTRAINT marcador_eventos_ajuste
    CHECK ((tipo = 'ajuste') = (puntos IS NOT NULL AND set_numero IS NULL)),
  ADD CONSTRAINT marcador_eventos_set_con_puntos CHECK (set_numero IS NULL OR puntos IS NOT NULL);
`;

/**
 * A player can play doubles (and mixed doubles) in several categories: one pair per modality
 * and category, no longer one per modality. Each member row carries its pair's category (kept
 * in step when the pair changes category).
 */
const PAIRS_PER_CATEGORY = `
ALTER TABLE pareja_integrantes ADD COLUMN categoria_id smallint;
UPDATE pareja_integrantes r SET categoria_id = p.categoria_id FROM parejas p WHERE p.id = r.pareja_id;
ALTER TABLE pareja_integrantes ALTER COLUMN categoria_id SET NOT NULL;
ALTER TABLE parejas ADD CONSTRAINT parejas_id_modalidad_categoria_key
  UNIQUE (id, modalidad_id, categoria_id);
ALTER TABLE pareja_integrantes ADD CONSTRAINT pareja_integrantes_categoria_fkey
  FOREIGN KEY (pareja_id, modalidad_id, categoria_id)
  REFERENCES parejas (id, modalidad_id, categoria_id) ON DELETE CASCADE ON UPDATE CASCADE;
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'pareja_integrantes'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) LIKE 'UNIQUE (modalidad_id, inscripcion_id)%'
  LOOP
    EXECUTE format('ALTER TABLE pareja_integrantes DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE pareja_integrantes ADD CONSTRAINT pareja_integrantes_una_por_categoria
  UNIQUE (modalidad_id, categoria_id, inscripcion_id) DEFERRABLE INITIALLY DEFERRED;
`;

/**
 * The player's identity document (only the organizer sees it): an import of several leagues'
 * files finds by it a player already registered. Unique in each tournament (none: any number).
 */
const PLAYER_DOCUMENT = `
ALTER TABLE inscripciones ADD COLUMN documento text
  CHECK (documento ~ '^[A-Z0-9]{1,30}$');
ALTER TABLE inscripciones ADD CONSTRAINT inscripciones_documento_unico
  UNIQUE (torneo_id, documento) DEFERRABLE INITIALLY DEFERRED;
`;

/**
 * A table's referee link can be taken away (no code until a new one is made). The links also
 * stop working at midnight of the tournament's last day (checked by the service).
 */
const REFEREE_LINK_OFF = `
ALTER TABLE marcadores ALTER COLUMN codigo_arbitro DROP NOT NULL;
`;

/**
 * The labels of the federation's old spreadsheet are gone (pairs and teams come from the
 * leagues' registration files or are made by hand): each player's doubles, mixed doubles and
 * team codes, and the label of each pair and team.
 */
const NO_LABELS = `
ALTER TABLE inscripciones
  DROP COLUMN pareja_dobles,
  DROP COLUMN pareja_mixtos,
  DROP COLUMN equipo;
ALTER TABLE parejas DROP COLUMN etiqueta;
ALTER TABLE equipos DROP COLUMN etiqueta;
`;

/**
 * The tournament's public link (the QR for players and spectators): a code of its own, made,
 * renewed or taken away by the organizer; none, the tournament isn't public.
 */
const PUBLIC_LINK = `
ALTER TABLE torneos ADD COLUMN codigo_publico text UNIQUE
  CHECK (codigo_publico ~ '^[A-Za-z0-9_-]{16,64}$');
`;

/**
 * The broadcast overlay's design, one per tournament (every table's overlay): where it sits,
 * its size, its two colours and what it shows. No row: the default design.
 */
const OVERLAY_DESIGN = `
CREATE TABLE disenos_overlay (
  torneo_id            uuid PRIMARY KEY REFERENCES torneos ON DELETE CASCADE,
  esquina              text NOT NULL
    CHECK (esquina IN ('bottom-left', 'bottom-right', 'top-left', 'top-right')),
  tamano               text NOT NULL CHECK (tamano IN ('small', 'medium', 'large')),
  color_base           text NOT NULL CHECK (color_base ~ '^#[0-9a-f]{6}$'),
  color_acento         text NOT NULL CHECK (color_acento ~ '^#[0-9a-f]{6}$'),
  mostrar_momento      boolean NOT NULL,
  mostrar_delegaciones boolean NOT NULL,
  mostrar_tarjetas     boolean NOT NULL,
  mostrar_sets         boolean NOT NULL,
  actualizado          timestamptz NOT NULL DEFAULT now()
);
`;

/** More of the overlay's design: corners, letters, capitals, margin, background, serve, bar. */
const OVERLAY_STYLE = `
ALTER TABLE disenos_overlay
  ADD COLUMN forma text NOT NULL DEFAULT 'rounded' CHECK (forma IN ('rounded', 'square')),
  ADD COLUMN letra text NOT NULL DEFAULT 'sans' CHECK (letra IN ('sans', 'condensed')),
  ADD COLUMN mayusculas boolean NOT NULL DEFAULT true,
  ADD COLUMN margen text NOT NULL DEFAULT 'medium' CHECK (margen IN ('small', 'medium', 'large')),
  ADD COLUMN fondo text NOT NULL DEFAULT 'solid' CHECK (fondo IN ('solid', 'translucent')),
  ADD COLUMN mostrar_saque boolean NOT NULL DEFAULT true,
  ADD COLUMN mostrar_barra boolean NOT NULL DEFAULT true;
`;

/**
 * «U9», the youngest category: before U11 (the others move one place). Tournaments point at
 * the catalog's ids, so none of them changes.
 */
const U9_CATEGORY = `
UPDATE categorias SET orden = orden + 1
WHERE deporte_id = (SELECT id FROM deportes WHERE codigo = 'tenis-de-mesa');
INSERT INTO categorias (deporte_id, codigo, nombre, edad_max, orden)
SELECT id, 'sub-9', 'U9', 9, 1 FROM deportes WHERE codigo = 'tenis-de-mesa'
ON CONFLICT DO NOTHING;
`;

/**
 * Roles. Every account is a «visor» (sees, and runs the broadcasts shared with it) unless it has
 * an active subscription («organizador»: creates and changes its tournaments) or is the
 * «superusuario» (the platform's owner: only set here, in the database, never by the API).
 * A subscription is one row per grant (the history stays): active while «desde» has come and
 * «hasta» hasn't (null: it never ends). Ending one early sets its «hasta» to now. Once none is
 * active, the account's tournaments are read only (their public page stays).
 *
 * The accounts that already have tournaments stay organizers: a subscription without end.
 */
const ROLES = `
ALTER TABLE usuarios ADD COLUMN superusuario boolean NOT NULL DEFAULT false;

CREATE TYPE plan_suscripcion   AS ENUM ('mensual', 'anual', 'sin_vencimiento');
CREATE TYPE origen_suscripcion AS ENUM ('inicial', 'manual', 'pasarela');

CREATE TABLE suscripciones (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id   uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  plan         plan_suscripcion NOT NULL,
  desde        timestamptz NOT NULL DEFAULT now(),
  hasta        timestamptz,
  origen       origen_suscripcion NOT NULL,
  -- The superuser who activated it by hand (null: given at the start, or paid).
  otorgada_por uuid REFERENCES usuarios ON DELETE SET NULL,
  -- The gateway's payment, once there is one.
  referencia   text CHECK (char_length(referencia) BETWEEN 1 AND 200),
  creada       timestamptz NOT NULL DEFAULT now(),
  CHECK (plan = 'sin_vencimiento' OR hasta IS NOT NULL),
  CHECK (hasta IS NULL OR hasta >= desde)
);
CREATE INDEX suscripciones_usuario ON suscripciones (usuario_id, hasta);

INSERT INTO suscripciones (usuario_id, plan, origen)
SELECT DISTINCT organizador_id, 'sin_vencimiento'::plan_suscripcion,
       'inicial'::origen_suscripcion
FROM torneos;
`;

export const MIGRATIONS: Migration[] = [
  { version: 1, name: 'modelo relacional', sql: SCHEMA },
  { version: 2, name: 'límites de intentos', sql: ATTEMPTS },
  { version: 3, name: 'modalidades y parejas', sql: PAIRS },
  { version: 4, name: 'dobles y mixtos disponibles', sql: DOUBLES_AVAILABLE },
  { version: 5, name: 'equipos y encuentros', sql: TEAMS },
  { version: 6, name: 'duración de los encuentros', sql: ENCOUNTER_MINUTES },
  { version: 7, name: 'final directa de equipos', sql: DIRECT_TEAMS },
  { version: 8, name: 'A o B / X o Y a mano', sql: ENCOUNTER_CHOICE },
  { version: 9, name: 'sorteo ABC / XYZ de los encuentros', sql: ENCOUNTER_TOSS },
  {
    version: 10,
    name: 'encuentros de 2 horas, programados uno a uno',
    sql: ENCOUNTER_BY_ENCOUNTER,
  },
  { version: 11, name: 'grupos sucesivos', sql: GROUP_ROUNDS },
  { version: 12, name: 'resumen de cada torneo', sql: TOURNAMENT_SUMMARY },
  { version: 13, name: 'categorías U11, U13…', sql: U_CATEGORIES },
  { version: 14, name: 'códigos de liga de hasta 20', sql: LONGER_CODES },
  { version: 15, name: 'categoría Libre', sql: FREE_CATEGORY },
  { version: 16, name: 'sin permisos para los roles públicos de Supabase', sql: NO_PUBLIC_ROLES },
  { version: 17, name: 'marcadores en vivo de la transmisión', sql: LIVE_SCOREBOARDS },
  { version: 18, name: 'video de YouTube de cada mesa', sql: TABLE_STREAMS },
  { version: 19, name: 'delegación de cada lado en el marcador', sql: LIVE_DELEGATIONS },
  { version: 20, name: 'siguiente set en el marcador', sql: LIVE_NEXT_SET },
  { version: 21, name: 'enlace de árbitro de cada mesa', sql: REFEREE_LINKS },
  { version: 22, name: 'todos contra todos', sql: ROUND_ROBIN },
  { version: 23, name: 'aceptación de términos y privacidad', sql: TERMS_ACCEPTED },
  { version: 24, name: 'partido al aire de cada mesa', sql: LIVE_ON_AIR },
  { version: 25, name: 'quién saca primero en cada set de dobles', sql: LIVE_SET_SERVER },
  { version: 26, name: 'corregir un set cerrado del marcador', sql: LIVE_SET_FIX },
  { version: 27, name: 'parejas en varias categorías', sql: PAIRS_PER_CATEGORY },
  { version: 28, name: 'documento de cada jugador', sql: PLAYER_DOCUMENT },
  { version: 29, name: 'desactivar el enlace de árbitro', sql: REFEREE_LINK_OFF },
  { version: 30, name: 'sin etiquetas de parejas y equipos', sql: NO_LABELS },
  { version: 31, name: 'enlace público del torneo', sql: PUBLIC_LINK },
  { version: 32, name: 'diseño del overlay', sql: OVERLAY_DESIGN },
  { version: 33, name: 'más opciones del overlay', sql: OVERLAY_STYLE },
  { version: 34, name: 'categoría U9', sql: U9_CATEGORY },
  { version: 35, name: 'roles y suscripciones', sql: ROLES },
];

/** What the migrations need from the database. */
export interface MigrationClient {
  query(text: string, params?: unknown[]): Promise<unknown[]>;
  /** Runs a script of several statements as one implicit transaction (simple query protocol). */
  exec(script: string): Promise<void>;
}

/**
 * Brings the database up to the latest migration. Returns the versions applied now (none if it
 * was already up to date). Supabase's public REST API can't see any table: row level security
 * is on in all of them, with no policies (the backend owns the tables, and an owner isn't bound
 * by RLS). The caller makes sure no other backend migrates at the same time.
 */
export async function migrate(
  client: MigrationClient,
  migrations: Migration[] = MIGRATIONS,
): Promise<number[]> {
  await client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version  integer PRIMARY KEY,
    nombre   text NOT NULL,
    aplicada timestamptz NOT NULL DEFAULT now()
  )`);
  const rows = (await client.query('SELECT version FROM schema_migrations')) as {
    version: number;
  }[];
  const done = new Set(rows.map((row) => row.version));

  const applied: number[] = [];
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
    if (done.has(migration.version)) continue;
    // The script, RLS and its record go as one script: PostgreSQL runs the statements of a
    // single simple query as one implicit transaction, all or nothing. (No explicit BEGIN:
    // after an error it would leave a pooled connection in a failed transaction.)
    const record = `INSERT INTO schema_migrations (version, nombre) VALUES (${String(migration.version)}, '${migration.name.replaceAll("'", "''")}');`;
    try {
      await client.exec(`${migration.sql}\n${ROW_SECURITY}\n${record}`);
    } catch (error) {
      throw new Error(
        `No se pudo aplicar la migración ${String(migration.version)} (${migration.name}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    applied.push(migration.version);
  }
  return applied;
}
