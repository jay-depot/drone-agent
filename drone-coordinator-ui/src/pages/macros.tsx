import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthenticatedFetch } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ErrorBanner } from '@/components/error-banner';
import { extractApiError, networkErrorMessage } from '@/hooks/use-api';
import { usePaginationOffset } from '@/hooks/use-pagination-offset';
import type { Macro } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { paginationRange } from '@/lib/pagination';

const PAGE_SIZE = 12;

export default function MacrosPage() {
  const navigate = useNavigate();
  const authFetch = useAuthenticatedFetch();
  const { error: showError } = useToast();
  const [macros, setMacros] = useState<Macro[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const { offset, setOffset } = usePaginationOffset(PAGE_SIZE);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Macro | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  useEffect(() => {
    async function fetchMacros() {
      setLoading(true);
      setError(null);
      try {
        const res = await authFetch('/api/macros');
        if (res.ok) {
          setMacros(await res.json());
        }
      } catch {
        setError('Failed to load macros');
      } finally {
        setLoading(false);
      }
    }
    fetchMacros();
  }, [authFetch]);

  const filtered = macros.filter(m => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      m.id.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)
    );
  });

  const total = filtered.length;
  const paged = filtered.slice(offset, offset + PAGE_SIZE);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleteLoading(true);
    try {
      const res = await authFetch(`/api/macros/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        showError(await extractApiError(res));
        return;
      }
      setMacros(prev => prev.filter(m => m.id !== deleteTarget.id));
      setDeleteOpen(false);
      setDeleteTarget(null);
    } catch (err) {
      showError(networkErrorMessage(err));
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Macros</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Swarm-wide macro definitions
          </p>
        </div>
        <Button onClick={() => navigate('/macros/new')}>New Macro</Button>
      </div>

      <ErrorBanner message={error} />

      <div className="mb-4">
        <Input
          placeholder="Search macros..."
          value={search}
          onChange={e => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map(i => (
            <Card key={i}>
              <CardHeader className="pb-2">
                <Skeleton className="h-5 w-32" />
              </CardHeader>
              <CardContent>
                <Skeleton className="h-4 w-full mb-2" />
                <Skeleton className="h-4 w-3/4" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : paged.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg">
            {search ? 'No macros match your search' : 'No macros defined'}
          </p>
          <p className="text-sm mt-1">
            {search
              ? 'Try a different search term.'
              : 'Macros define reusable slash commands available to agents across the swarm.'}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {paged.map(macro => (
              <Card
                key={macro.id}
                className="cursor-pointer hover:ring-2 hover:ring-ring/50 transition-all"
                onClick={() => navigate(`/macros/${macro.id}`)}
              >
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-lg font-mono">
                      /{macro.id}
                    </CardTitle>
                    <Badge variant="outline" className="text-xs">
                      {macro.scope}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground mb-3">
                    {macro.description}
                  </p>
                  <div className="text-xs text-muted-foreground space-y-1">
                    <div className="flex justify-between">
                      <span>ID</span>
                      <span className="font-mono">{macro.id}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Updated</span>
                      <span>
                        {new Date(macro.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <div
                    className="mt-3 pt-3 border-t"
                    onClick={e => e.stopPropagation()}
                  >
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        setDeleteTarget(macro);
                        setDeleteOpen(true);
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between mt-4">
              <p className="text-sm text-muted-foreground">
                Showing {paginationRange(offset, PAGE_SIZE, total)}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset(offset - PAGE_SIZE)}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <Dialog
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
          setDeleteTarget(null);
        }}
        onConfirm={handleDelete}
        title="Delete Macro"
        description={
          deleteTarget
            ? `Are you sure you want to delete "/${deleteTarget.id}"? This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        variant="destructive"
        loading={deleteLoading}
      />
    </div>
  );
}
