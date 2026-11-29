import { create } from 'zustand';
import { apiRequest } from '../lib/api.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'teacher' | 'admin';
  authSource: 'meetcore' | 'django';
}

interface AuthResponse {
  token: string;
  user: AuthUser;
}

const TOKEN_KEY = 'meetcore_jwt';
const THEME_KEY = 'meetcore_theme';

interface AuthState {
  token: string;
  user: AuthUser | null;
  loading: boolean;
  theme: 'dark' | 'light';
  initSession: () => Promise<void>;
  setExternalToken: (token: string) => Promise<void>;
  signup: (input: { name: string; email: string; password: string }) => Promise<AuthUser>;
  login: (input: { email: string; password: string }) => Promise<AuthUser>;
  logout: () => void;
  toggleTheme: () => void;
}

function applyThemeClass(theme: 'dark' | 'light'): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}

const savedTheme = (localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark') as 'dark' | 'light';
applyThemeClass(savedTheme);

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: null,
  loading: Boolean(localStorage.getItem(TOKEN_KEY)),
  theme: savedTheme,

  initSession: async () => {
    const token = get().token;
    if (!token) {
      set({ loading: false, user: null });
      return;
    }

    try {
      const data = await apiRequest<{ user: AuthUser }>('/api/auth/me', { token });
      set({ user: data.user, loading: false });
    } catch {
      localStorage.removeItem(TOKEN_KEY);
      set({ token: '', user: null, loading: false });
    }
  },

  setExternalToken: async (nextToken: string) => {
    localStorage.setItem(TOKEN_KEY, nextToken);
    set({ token: nextToken, loading: true });
    await get().initSession();
  },

  signup: async (input) => {
    const data = await apiRequest<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      body: input,
    });
    localStorage.setItem(TOKEN_KEY, data.token);
    set({ token: data.token, user: data.user, loading: false });
    return data.user;
  },

  login: async (input) => {
    const data = await apiRequest<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: input,
    });
    localStorage.setItem(TOKEN_KEY, data.token);
    set({ token: data.token, user: data.user, loading: false });
    return data.user;
  },

  logout: () => {
    localStorage.removeItem(TOKEN_KEY);
    set({ token: '', user: null, loading: false });
  },

  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyThemeClass(next);
    set({ theme: next });
  },
}));
