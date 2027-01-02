import type { FastifyInstance } from 'fastify';
import type { CreateMacroRequest } from '../types.js';
import * as db from '../db/index.js';

export default function macroRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateMacroRequest }>('/macros', async (request, reply) => {
    try {
      const macro = db.createMacro(request.body);
      return reply.code(201).send(macro);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: message });
    }
  });

  app.get('/macros', async () => {
    // codeql[js/reflected-xss]
    return db.listMacros();
  });

  app.get<{ Params: { id: string } }>('/macros/:id', async (request, reply) => {
    const macro = db.getMacro(request.params.id);
    if (!macro) {
      return reply.code(404).send({ error: 'Macro not found' });
    }
    // codeql[js/reflected-xss]
    return macro;
  });

  app.put<{ Params: { id: string }; Body: Partial<CreateMacroRequest> }>(
    '/macros/:id',
    async (request, reply) => {
      let macro;
      try {
        macro = db.updateMacro(request.params.id, request.body);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return reply.code(400).send({ error: message });
      }
      if (!macro) {
        return reply.code(404).send({ error: 'Macro not found' });
      }
      // codeql[js/reflected-xss]
      return macro;
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/macros/:id',
    async (request, reply) => {
      const deleted = db.deleteMacro(request.params.id);
      if (!deleted) {
        return reply.code(404).send({ error: 'Macro not found' });
      }
      return { success: true };
    }
  );
}
