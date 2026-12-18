// The tournament's public page: the organizer's side of its link (by the tournament) and the
// page itself (by the link's code, without a session).
import type { RequestHandler } from 'express';
import * as service from '../services/public.service.ts';
import { textParam } from './parse.ts';

const slug = (request: Parameters<RequestHandler>[0]) => textParam(request, 'tournamentId');
const code = (request: Parameters<RequestHandler>[0]) => textParam(request, 'code');

export const getPublicLink: RequestHandler = async (request, response) => {
  response.json(await service.publicLink(slug(request)));
};

export const renewPublicLink: RequestHandler = async (request, response) => {
  response.json(await service.renewPublicLink(slug(request)));
};

export const removePublicLink: RequestHandler = async (request, response) => {
  response.json(await service.removePublicLink(slug(request)));
};

export const publicTournaments: RequestHandler = async (_request, response) => {
  response.json(await service.publicTournaments());
};

export const publicTournament: RequestHandler = async (request, response) => {
  response.json(await service.publicTournament(code(request)));
};

export const publicBoards: RequestHandler = async (request, response) => {
  response.json(await service.publicBoards(code(request)));
};
