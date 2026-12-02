import { useEffect } from 'react';

export function useDocumentTitle(title: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title ? `${title} | AbhayaSakhi` : 'AbhayaSakhi';
    return () => {
      document.title = previous;
    };
  }, [title]);
}
