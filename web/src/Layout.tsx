import { NavLink, Outlet } from 'react-router-dom';

export function Layout() {
  return (
    <>
      <nav className="nav">
        <span className="brand">Tidepool</span>
        <NavLink to="/incidents">Incidents</NavLink>
        <NavLink to="/services">Services</NavLink>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}
