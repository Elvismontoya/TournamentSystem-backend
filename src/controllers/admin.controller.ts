// Controllers of the superuser's panel.
import type { Request, RequestHandler } from 'express';
import { HttpError } from '../httpError.ts';
import { currentUser } from '../middleware/auth.ts';
import { SUBSCRIPTION_PLANS, type Role, type SubscriptionPlan } from '../models/user.ts';
import * as service from '../services/admin.service.ts';
import { body, str, textParam } from './parse.ts';

const ROLES: readonly Role[] = ['visor', 'organizador', 'superusuario'];

/** ?buscar= (text to find; none: all). */
const search = (request: Request): string =>
  typeof request.query.buscar === 'string' ? request.query.buscar.slice(0, 120) : '';

/** ?pagina= (1 the first; anything else: 1). */
function page(request: Request): number {
  const value = Number(request.query.pagina);
  return Number.isInteger(value) && value >= 1 && value <= 10_000 ? value : 1;
}

/** ?rol= (visor, organizador or superusuario; none: every role). */
function role(request: Request): Role | null {
  const value = request.query.rol;
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !ROLES.includes(value as Role)) {
    throw new HttpError(400, '«rol» debe ser visor, organizador o superusuario.');
  }
  return value as Role;
}

function plan(value: unknown): SubscriptionPlan {
  const text = str(value, 'plan');
  if (!SUBSCRIPTION_PLANS.includes(text as SubscriptionPlan)) {
    throw new HttpError(400, '«plan» debe ser mensual, anual o sin_vencimiento.');
  }
  return text as SubscriptionPlan;
}

export const summary: RequestHandler = async (_request, response) => {
  response.json(await service.summary());
};

export const accounts: RequestHandler = async (request, response) => {
  response.json(await service.accounts(search(request), role(request), page(request)));
};

export const tournaments: RequestHandler = async (request, response) => {
  response.json(await service.tournaments(search(request), page(request)));
};

/** { plan } */
export const activate: RequestHandler = async (request, response) => {
  response.json(
    await service.activate(
      textParam(request, 'userId'),
      plan(body(request).plan),
      currentUser(response),
    ),
  );
};

export const confirm: RequestHandler = async (request, response) => {
  response.json(await service.confirm(textParam(request, 'userId')));
};

export const deactivate: RequestHandler = async (request, response) => {
  response.json(await service.deactivate(textParam(request, 'userId')));
};
