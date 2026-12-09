import type { ReactNode } from 'react';
import { ToastViewport } from './components/ui';
import { DocumentPortalShell } from './document-portal-shell';
import { DocumentControlProvider } from './lib/store';

export const metadata = {
  title: 'Document Management',
  description: 'Upload, route, approve and sign controlled documents. Records are stored in DLE Enterprise.',
};

export default function DocumentManagementLayout({ children }: { children: ReactNode }) {
  return (
    <DocumentControlProvider>
      <DocumentPortalShell>{children}</DocumentPortalShell>
      <ToastViewport />
    </DocumentControlProvider>
  );
}
