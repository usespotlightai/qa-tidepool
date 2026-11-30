import { NavLink, Outlet } from 'react-router-dom';

export function Layout() {
  return (
    <>
      <nav className="nav">
        <span className="brand">Tidepool</span>
        <NavLink to="/incidents">Incidents</NavLink>
        <NavLink to="/services">Services</NavLink>
        <NavLink to="/action-items">Action items</NavLink>
        <NavLink to="/slo">SLO</NavLink>
        <NavLink to="/reports">Reports</NavLink>
        <NavLink to="/notifications">Notifications</NavLink>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}
