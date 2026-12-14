import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found');

  return (
    <section>
      <h1>Page not found</h1>
      <p>The page you're looking for doesn't exist.</p>
      <Link to="/incidents">Back to incidents</Link>
    </section>
  );
}
