import { NavLink, Outlet } from 'react-router-dom';
import { TimeZoneSelect } from './TimeZoneContext';

export function Layout() {
  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <nav className="nav">
        <span className="brand">Tidepool</span>
        <NavLink to="/incidents">Incidents</NavLink>
        <NavLink to="/services">Services</NavLink>
        <NavLink to="/action-items">Action items</NavLink>
        <NavLink to="/slo">SLO</NavLink>
        <NavLink to="/reports">Reports</NavLink>
        <NavLink to="/notifications">Notifications</NavLink>
        <TimeZoneSelect />
      </nav>
      <main id="main-content" tabIndex={-1}>
        <Outlet />
      </main>
    </>
  );
}
