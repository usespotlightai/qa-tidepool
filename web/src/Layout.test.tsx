import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Layout } from './Layout';
import { makeFakeClient, renderWithProviders } from './test-utils';

const NAV_LINKS: [string, string][] = [
  ['Incidents', '/incidents'],
  ['Services', '/services'],
  ['Action items', '/action-items'],
  ['SLO', '/slo'],
  ['Reports', '/reports'],
  ['Notifications', '/notifications'],
];

function renderLayout(route = '/incidents') {
  return renderWithProviders(
    <Routes>
      <Route element={<Layout />}>
        <Route path="*" element={null} />
      </Route>
    </Routes>,
    { route, client: makeFakeClient() },
  );
}

function navLink(name: string) {
  return within(screen.getByRole('navigation')).getByRole('link', { name });
}

describe('Layout', () => {
  it('puts the skip link first, pointing at the main content', async () => {
    renderLayout();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(document.getElementById('main-content')).toBeInTheDocument();
    expect(skip.compareDocumentPosition(screen.getByRole('navigation')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.tab();
    expect(document.activeElement).toBe(skip);
  });

  it.each(NAV_LINKS)('links %s to %s', (name, path) => {
    renderLayout();
    expect(navLink(name)).toHaveAttribute('href', path);
  });

  it('has exactly the expected nav links', () => {
    renderLayout();
    expect(within(screen.getByRole('navigation')).getAllByRole('link')).toHaveLength(NAV_LINKS.length);
  });

  it.each(NAV_LINKS)('marks %s as the current page on %s', (name, path) => {
    renderLayout(path);
    for (const [other] of NAV_LINKS) {
      if (other === name) expect(navLink(other)).toHaveAttribute('aria-current', 'page');
      else expect(navLink(other)).not.toHaveAttribute('aria-current');
    }
  });

  it('marks Incidents as current on a nested incident route', () => {
    renderLayout('/incidents/5');
    expect(navLink('Incidents')).toHaveAttribute('aria-current', 'page');
    for (const [other] of NAV_LINKS.slice(1)) expect(navLink(other)).not.toHaveAttribute('aria-current');
  });

  it.each(['/', '/no-such-page'])('marks no link as current on %s', (route) => {
    renderLayout(route);
    for (const [name] of NAV_LINKS) expect(navLink(name)).not.toHaveAttribute('aria-current');
  });
});
