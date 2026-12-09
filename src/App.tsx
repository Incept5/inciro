import { useCallback, useEffect, useState } from 'react';
import { Board } from './components/Board';
import { Dashboard } from './components/Dashboard';
import type { User } from './types';

export function App() {
  const [path, setPath] = useState(location.pathname);
  const [me, setMe] = useState<User | null>(null);

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    window.addEventListener('popstate', onPop);
    fetch('/api/me').then((r) => {
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return null; }
      return r.json();
    }).then((u) => u && setMe(u));
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((p: string) => {
    history.pushState(null, '', p);
    setPath(p);
  }, []);

  const m = path.match(/^\/b\/([\w-]+)/);
  if (m) return <Board key={m[1]} id={m[1]} navigate={navigate} />;
  return <Dashboard navigate={navigate} me={me} />;
}
