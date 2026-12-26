"use client";

import React, { createContext, useContext, useSyncExternalStore } from 'react';

import { AUTH_CHANGED, getAuthToken, getUserEmail, setAuthToken } from '@/lib/api';

interface AuthContextType {
  token: string | null;
  userEmail: string | null;
  isLoading: boolean;
  login: (token: string, email: string) => void;
  logout: () => void;
}

function subscribe(onChange: () => void) {
  window.addEventListener(AUTH_CHANGED, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(AUTH_CHANGED, onChange);
    window.removeEventListener('storage', onChange);
  };
}

const serverSnapshot = () => undefined;

const AuthContext = createContext<AuthContextType>({
  token: null,
  userEmail: null,
  isLoading: true,
  login: () => {},
  logout: () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const token = useSyncExternalStore(subscribe, getAuthToken, serverSnapshot);
  const userEmail = useSyncExternalStore(subscribe, getUserEmail, serverSnapshot);
  const isLoading = token === undefined;
  const login = (newToken: string, email: string) => setAuthToken(newToken, email);
  const logout = () => setAuthToken(null);

  return (
    <AuthContext.Provider value={{ token: token ?? null, userEmail: userEmail ?? null, isLoading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
