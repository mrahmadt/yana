import type { Place } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { canLocate, lookupOutcome, PlacesPage } from './places-page';

beforeAll(() => startI18n(['en']));

describe('lookupOutcome', () => {
  const at = { lat: 1, lng: 2, address: null };
  it('keeps a typed address only when a lookup service found the point', () => {
    expect(lookupOutcome({ source: 'openstreetmap', found: [at] }, ' Olaya St ')).toEqual({
      point: { ...at, address: 'Olaya St' },
    });
    expect(lookupOutcome({ source: 'google', found: [{ ...at, address: 'Olaya Street, Riyadh' }] }, 'olaya')).toEqual({
      point: { ...at, address: 'Olaya Street, Riyadh' },
    });
    expect(lookupOutcome({ source: 'coordinates', found: [at] }, '1, 2')).toEqual({ point: at });
    expect(lookupOutcome({ source: 'link', found: [at] }, 'https://maps.app.goo.gl/x')).toEqual({ point: at });
  });

  it('offers several matches to choose from, and says when there is none', () => {
    const two = [at, { lat: 3, lng: 4, address: 'B' }];
    expect(lookupOutcome({ source: 'google', found: two }, 'x')).toEqual({ matches: two });
    expect(lookupOutcome({ source: 'google', found: [] }, 'x')).toEqual({ none: true });
  });
});

describe('canLocate', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('offers the current location in a browser, and not in Yana Desktop, which refuses it', () => {
    vi.stubGlobal('navigator', { geolocation: {} });
    vi.stubGlobal('window', { isSecureContext: true });
    expect(canLocate()).toBe(true);
    vi.stubGlobal('window', { isSecureContext: true, yanaShell: { notify: async () => false } });
    expect(canLocate()).toBe(false);
  });
});

it('lists saved places with their address, never map numbers, radius and a menu each', () => {
  const client = new QueryClient();
  const places: Place[] = [
    { id: 'a', name: 'Home', lat: 24.7136, lng: 46.6753, radiusM: 150, address: null, mapsUrl: 'https://x' },
    { id: 'b', name: 'Work', lat: 1, lng: 2, radiusM: 300, address: 'Olaya St', mapsUrl: 'https://y' },
  ];
  client.setQueryData(['places'], places);
  const text = renderToStaticMarkup(h(QueryClientProvider, { client }, h(PlacesPage)));
  expect(text).toContain('<bdi>A point on the map</bdi> · 150 m around it');
  expect(text).toContain('<bdi>Olaya St</bdi> · 300 m around it');
  expect(text).toContain('aria-label="More actions for Work"');
  client.setQueryData(['places'], []);
  expect(renderToStaticMarkup(h(QueryClientProvider, { client }, h(PlacesPage)))).toContain('No places yet');
});
