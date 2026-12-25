import { TslPlatformApp } from '@/components/TslPlatformApp';
import type { LexiconEntry } from '@/types/sign';

export default async function HomePage() {
  let entries: LexiconEntry[] = [];

  if (process.env.NEXT_PUBLIC_STATIC_EXPORT !== '1') {
    const { listLexiconEntries } = await import('@/lib/db');
    entries = listLexiconEntries({ sort: 'top_votes' });
  }

  return (
    <TslPlatformApp
      initialEntries={entries}
      initialSources={[]}
      initialLogs={[]}
    />
  );
}
