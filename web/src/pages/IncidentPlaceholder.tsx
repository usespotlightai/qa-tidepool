import { useParams } from 'react-router-dom';

export function IncidentPlaceholder() {
  const { id } = useParams();
  return <h1>Incident {id}</h1>;
}
