'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export interface CreatedFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  chunkCount: number;
}

export interface CreatedTransfer {
  publicId: string;
  uploadToken: string;
  expiresAt: string;
  uploadDeadline: string;
  chunkSize: number;
  totalBytes: number;
  files: CreatedFile[];
}

interface UploadSessionValue {
  files: File[];
  setFiles: (files: File[]) => void;
  addFiles: (files: File[]) => void;
  removeFile: (index: number) => void;
  clear: () => void;
  password: string;
  setPassword: (value: string) => void;
  created: CreatedTransfer | null;
  setCreated: (value: CreatedTransfer | null) => void;
  reset: () => void;
}

const UploadSessionContext = createContext<UploadSessionValue | null>(null);

export function UploadSessionProvider({ children }: { children: ReactNode }) {
  const [files, setFilesState] = useState<File[]>([]);
  const [password, setPassword] = useState('');
  const [created, setCreated] = useState<CreatedTransfer | null>(null);

  const setFiles = useCallback((next: File[]) => setFilesState(next), []);

  const addFiles = useCallback((incoming: File[]) => {
    setFilesState((current) => {
      const seen = new Set(current.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
      const merged = [...current];
      for (const file of incoming) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(file);
        }
      }
      return merged;
    });
  }, []);

  const removeFile = useCallback((index: number) => {
    setFilesState((current) => current.filter((_, i) => i !== index));
  }, []);

  const clear = useCallback(() => setFilesState([]), []);

  const reset = useCallback(() => {
    setFilesState([]);
    setPassword('');
    setCreated(null);
  }, []);

  const value = useMemo<UploadSessionValue>(
    () => ({ files, setFiles, addFiles, removeFile, clear, password, setPassword, created, setCreated, reset }),
    [files, setFiles, addFiles, removeFile, clear, password, created, reset],
  );

  return <UploadSessionContext.Provider value={value}>{children}</UploadSessionContext.Provider>;
}

export function useUploadSession(): UploadSessionValue {
  const context = useContext(UploadSessionContext);
  if (!context) throw new Error('useUploadSession must be used inside UploadSessionProvider');
  return context;
}
