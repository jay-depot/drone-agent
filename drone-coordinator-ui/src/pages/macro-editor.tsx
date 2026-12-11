import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuthenticatedFetch } from '@/hooks/use-auth';
import type { Macro, CreateMacroRequest } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner } from '@/components/error-banner';

/** Extract the command name from a `#! /<command>` shebang line, or null. */
function commandFromBody(body: string): string | null {
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^#!\s*\/([A-Za-z0-9_-]+)/.exec(trimmed);
    return match ? match[1] : null;
  }
  return null;
}

export default function MacroEditorPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const authFetch = useAuthenticatedFetch();
  const isEdit = !!id;

  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [macroId, setMacroId] = useState('');
  const [body, setBody] = useState('');

  useEffect(() => {
    if (!id) return;

    async function fetchMacro() {
      try {
        const res = await authFetch(`/api/macros/${id}`);
        if (res.ok) {
          const m: Macro = await res.json();
          setMacroId(m.id);
          setBody(m.body);
        } else {
          setError('Macro not found');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load macro');
      } finally {
        setLoading(false);
      }
    }
    fetchMacro();
  }, [id, authFetch]);

  /** Fill an empty id field from the body's `#!` line. */
  const fillIdFromBody = (value: string) => {
    if (isEdit || macroId.trim()) return;
    const command = commandFromBody(value);
    if (command) setMacroId(command);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!macroId.trim()) {
      setError('ID is required');
      return;
    }
    if (!body.trim()) {
      setError('Body is required');
      return;
    }

    setSaving(true);
    try {
      const bodyData: CreateMacroRequest = {
        id: macroId.trim(),
        body,
      };

      if (isEdit) {
        const res = await authFetch(`/api/macros/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyData),
        });
        if (res.ok) {
          navigate(`/macros/${id}`);
        } else {
          const data = await res.json().catch(() => ({}));
          setError(data.error || 'Failed to update macro');
        }
      } else {
        const res = await authFetch('/api/macros', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyData),
        });
        if (res.ok) {
          const created = await res.json();
          navigate(`/macros/${created.id}`);
        } else {
          const data = await res.json().catch(() => ({}));
          setError(data.error || 'Failed to create macro');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div>
        <div className="flex items-center gap-4 mb-6">
          <Button variant="outline" size="sm" onClick={() => navigate(-1)}>
            ← Back
          </Button>
          <Skeleton className="h-8 w-48" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-4 mb-6">
        <Button variant="outline" size="sm" onClick={() => navigate(-1)}>
          ← Back
        </Button>
        <div>
          <h1 className="text-2xl font-bold">
            {isEdit ? 'Edit Macro' : 'New Macro'}
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            {isEdit ? `Editing "/${macroId}"` : 'Create a new swarm-wide macro'}
          </p>
        </div>
      </div>

      <ErrorBanner message={error} />

      <form onSubmit={handleSubmit} className="max-w-2xl space-y-4">
        <div>
          <label htmlFor="macro-id" className="block text-sm font-medium mb-1">
            ID *
          </label>
          <Input
            id="macro-id"
            value={macroId}
            onChange={e => setMacroId(e.target.value)}
            onBlur={() => fillIdFromBody(body)}
            placeholder="my-macro"
            disabled={isEdit}
            className={isEdit ? 'opacity-50' : ''}
          />
          <p className="text-xs text-muted-foreground mt-1">
            The command name without the leading slash. Auto-filled from the
            body&apos;s <code>#!</code> line on blur.
          </p>
        </div>

        <div>
          <label htmlFor="body" className="block text-sm font-medium mb-1">
            Body *
          </label>
          <textarea
            id="body"
            value={body}
            onChange={e => setBody(e.target.value)}
            onBlur={() => fillIdFromBody(body)}
            placeholder={
              '#! /deploy Deploy the stack\n/deploy\nRun the deployment.'
            }
            className="w-full px-3 py-2 border rounded-md text-sm bg-background min-h-[300px] font-mono"
          />
        </div>

        <div className="rounded-md border bg-muted/40 p-4 text-xs space-y-2">
          <p className="font-medium">Macro DSL</p>
          <p>
            The first non-empty line is the shebang:{' '}
            <code className="font-mono">#! /&lt;command&gt; [description]</code>
            . The command name is the macro id.
          </p>
          <p>
            Every following line is a step. A line starting with{' '}
            <code className="font-mono">/</code> is a slash command (for example{' '}
            <code className="font-mono">/help</code>). Any other line is a chat
            prompt.
          </p>
          <p>
            Placeholders are substituted from the invocation arguments:{' '}
            <code className="font-mono">$1</code>,{' '}
            <code className="font-mono">$2</code> are positional;{' '}
            <code className="font-mono">$1?</code> is an optional positional;{' '}
            <code className="font-mono">$$</code> is the catch-all;{' '}
            <code className="font-mono">$$?</code> is an optional catch-all.
          </p>
        </div>

        <div className="flex gap-3 pt-2">
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create Macro'}
          </Button>
          <Button type="button" variant="outline" onClick={() => navigate(-1)}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
