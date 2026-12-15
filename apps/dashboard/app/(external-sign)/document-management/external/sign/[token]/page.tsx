import { ExternalSign } from './external-sign';

export const metadata = {
  title: 'Sign document',
  description: 'Review and sign a document sent to you. No DLE Connect account is required.',
};

export default async function ExternalSignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ExternalSign token={token} />;
}
