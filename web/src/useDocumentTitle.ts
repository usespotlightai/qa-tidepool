import { useEffect } from 'react';

const APP_NAME = 'Tidepool';

/** Sets the browser tab title to "<title> · Tidepool"; plain "Tidepool" when title is undefined. */
export function useDocumentTitle(title: string | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · ${APP_NAME}` : APP_NAME;
  }, [title]);
}
