import type { FastifyInstance } from 'fastify';
import type { CreatePersonaRequest } from '../types.js';
import * as db from '../db/index.js';
import { parsePersonaFrontmatter } from 'drone-common';

/**
 * Reject a persona write whose `systemPrompt` carries a blocking frontmatter
 * defect (an unclosed fence). Warnings (duplicate keys, a bad toolCallLimit) do
 * not block an automated writer. Returns an error message, or null when the
 * content is acceptable.
 */
function frontmatterError(systemPrompt: unknown): string | null {
  if (typeof systemPrompt !== 'string') return null;
  const result = parsePersonaFrontmatter(systemPrompt);
  if (result.valid) return null;
  return (
    result.diagnostics.find(d => d.severity === 'error')?.message ??
    'Invalid persona frontmatter.'
  );
}

export default function personaRoutes(app: FastifyInstance) {
  app.post<{ Body: CreatePersonaRequest }>(
    '/personas',
    async (request, reply) => {
      const error = frontmatterError(request.body?.systemPrompt);
      if (error) {
        return reply.code(400).send({ error });
      }
      const persona = db.createPersona(request.body);
      return reply.code(201).send(persona);
    }
  );

  app.get('/personas', async () => {
    return db.listPersonas();
  });

  app.get<{ Params: { id: string } }>(
    '/personas/:id',
    async (request, reply) => {
      const persona = db.getPersona(request.params.id);
      if (!persona) {
        return reply.code(404).send({ error: 'Persona not found' });
      }
      return persona;
    }
  );

  app.put<{ Params: { id: string }; Body: Partial<CreatePersonaRequest> }>(
    '/personas/:id',
    async (request, reply) => {
      const error = frontmatterError(request.body?.systemPrompt);
      if (error) {
        return reply.code(400).send({ error });
      }
      const persona = db.updatePersona(request.params.id, request.body);
      if (!persona) {
        return reply.code(404).send({ error: 'Persona not found' });
      }

      // codeql[js/reflected-xss]
      return persona;
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/personas/:id',
    async (request, reply) => {
      const deleted = db.deletePersonaWithSkills(request.params.id);
      if (!deleted) {
        return reply.code(404).send({ error: 'Persona not found' });
      }
      return { success: true };
    }
  );
}
