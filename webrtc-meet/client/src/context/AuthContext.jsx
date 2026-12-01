import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';

const TOKEN_STORAGE_KEY = 'meetcore_jwt';
const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      localStorage.setItem(TOKEN_STORAGE_KEY, urlToken);
      return urlToken;
    }
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  });
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return Boolean(params.get('token') || localStorage.getItem(TOKEN_STORAGE_KEY));
  });

  const persistSession = useCallback((nextToken, nextUser) => {
    localStorage.setItem(TOKEN_STORAGE_KEY, nextToken);
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken('');
    setUser(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function verifyExistingSession() {
      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const data = await apiRequest('/api/auth/me', { token });
        if (!cancelled) {
          setUser(data.user);
        }
      } catch {
        if (!cancelled) {
          logout();
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    verifyExistingSession();
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const signup = useCallback(
    async ({ name, email, password }) => {
      const data = await apiRequest('/api/auth/signup', {
        method: 'POST',
        body: { name, email, password },
      });
      persistSession(data.token, data.user);
      return data.user;
    },
    [persistSession]
  );

  const login = useCallback(
    async ({ email, password }) => {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      persistSession(data.token, data.user);
      return data.user;
    },
    [persistSession]
  );

  return (
    <AuthContext.Provider value={{ token, user, loading, signup, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
