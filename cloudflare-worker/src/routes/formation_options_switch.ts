/**
 * D9663 (#9663): `GET /api/formation/options-switch` → `{ on }`, for a signed-in member. Whether the
 * founder flow (#6708) may be shown: the global `formation_options` row only, a missing row is off, no
 * user or company override (D6704), and a branch studio always answers off. Reads nothing else.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { formationOptionsVisible } from '../services/formationCasePay';

const formationOptionsSwitch = new Hono<{ Bindings: Env }>();

formationOptionsSwitch.get('/', async (c) => {
  await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ on: await formationOptionsVisible(c.env) });
});

export const mount: RouteMount = { path: '/api/formation/options-switch', router: formationOptionsSwitch };
export default formationOptionsSwitch;
