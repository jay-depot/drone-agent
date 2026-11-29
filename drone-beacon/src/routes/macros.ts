import type { FastifyInstance } from 'fastify';
import type { CreateMacroRequest, Macro } from '../types.js';
import { getCoordinatorClient } from './context.js';
import * as db from '../db/index.js';
import { logger } from '../logger.js';

export default function macroRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateMacroRequest }>('/macros', async (request, reply) => {
    try {
      const macro = db.createMacro(request.body, { scope: 'local' });
      pushGlobalMacro(macro);
      return reply.code(201).send(macro);
    } catch (err) {
      return reply.code(400).send({ error: errorMessage(err) });
    }
  });

  app.get('/macros', async () => {
    return db.listMacros();
  });

  app.get<{ Params: { id: string } }>('/macros/:id', async (request, reply) => {
    const macro = db.getMacro(request.params.id);
    if (!macro) {
      return reply.code(404).send({ error: 'Macro not found' });
    }
    return macro;
  });

  app.put<{ Params: { id: string }; Body: Partial<CreateMacroRequest> }>(
    '/macros/:id',
    async (request, reply) => {
      try {
        const macro = db.updateMacro(request.params.id, request.body);
        if (!macro) {
          return reply.code(404).send({ error: 'Macro not found' });
        }
        pushGlobalMacro(macro);
        return macro;
      } catch (err) {
        return reply.code(400).send({ error: errorMessage(err) });
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/macros/:id',
    async (request, reply) => {
      const existing = db.getMacro(request.params.id);
      if (!existing) {
        return reply.code(404).send({ error: 'Macro not found' });
      }
      db.deleteMacro(request.params.id);
      pushDeleteMacroOnCoordinator(existing);
      return { success: true };
    }
  );

  function pushGlobalMacro(macro: Macro): void {
    if (macro.scope !== 'local') return;
    const client = getCoordinatorClient();
    if (client) {
      client.pushMacro(macro).catch(err => {
        logger.warn(`Failed to push macro to coordinator: ${err}`);
      });
    }
  }

  function pushDeleteMacroOnCoordinator(existing: Macro | undefined): void {
    if (!existing || existing.scope !== 'local') return;
    const client = getCoordinatorClient();
    if (client) {
      client.deleteMacro(existing.id).catch(err => {
        logger.warn(`Failed to delete macro from coordinator: ${err}`);
      });
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
