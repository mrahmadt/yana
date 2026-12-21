import { describe, expect, it } from 'vitest';
import { coordinatesIn, LookupError, lookUp, pinOfLink, type Send } from './lookup';

const answer = (status: number, text: string | null, location: string | null = null) => ({ status, text, location });

function fake(routes: Record<string, ReturnType<typeof answer>>) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const send: Send = async (url, headers) => {
    sent.push({ url, headers });
    const key = Object.keys(routes).find((start) => url.startsWith(start));
    if (!key) throw new Error(`unexpected ${url}`);
    return routes[key] ?? answer(500, null);
  };
  return { send, sent };
}

describe('coordinates', () => {
  it('reads a pair with a comma or a space, and refuses what is out of range', () => {
    expect(coordinatesIn('24.7136, 46.6753')).toEqual({ lat: 24.7136, lng: 46.6753, address: null });
    expect(coordinatesIn(' -33.86 151.2 ')).toEqual({ lat: -33.86, lng: 151.2, address: null });
    expect(coordinatesIn('95, 46')).toBeNull();
    expect(coordinatesIn('King Fahd Road 12')).toBeNull();
  });
});

describe('Google Maps links', () => {
  it('takes the pin, not the map centre', () => {
    expect(
      pinOfLink(
        'https://www.google.com/maps/place/Kingdom+Centre/@24.70,46.60,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d24.7113!4d46.6744',
      ),
    ).toEqual({ lat: 24.7113, lng: 46.6744, address: null });
    expect(pinOfLink('https://www.google.com/maps/search/?api=1&query=24.7%2C46.6')).toMatchObject({ lat: 24.7 });
    expect(pinOfLink('https://maps.google.com/?q=24.7,46.6')).toMatchObject({ lng: 46.6 });
    expect(pinOfLink('https://www.google.com/maps/search/24.71,+46.67')).toMatchObject({ lat: 24.71, lng: 46.67 });
    expect(pinOfLink('https://www.google.com/maps/@24.70,46.60,17z')).toBeNull();
    expect(pinOfLink('https://example.com/maps/?q=24.7,46.6')).toBeNull();
    expect(pinOfLink('https://google.evil.com/maps/?q=24.7,46.6')).toBeNull();
    expect(pinOfLink('https://www.google.co.uk/maps/?q=24.7,46.6')).toMatchObject({ lat: 24.7 });
    expect(pinOfLink('https://www.google.com/maps/search/%E0%A4%A')).toBeNull();
  });

  it('follows a shared short link to Google and reads its pin', async () => {
    const { send } = fake({
      'https://maps.app.goo.gl/abc': answer(302, null, 'https://www.google.com/maps/place/X/data=!3d24.5!4d46.5'),
    });
    expect(await lookUp('https://maps.app.goo.gl/abc', { googleKey: null, send })).toEqual({
      source: 'link',
      found: [{ lat: 24.5, lng: 46.5, address: null }],
    });
  });

  it('looks up the name and address of a shared place whose link holds no point', async () => {
    const { send, sent } = fake({
      'https://maps.app.goo.gl/named': answer(
        302,
        null,
        'https://www.google.com/maps/place/Kronborg+Slot,+Kronborg+1B,+3000+Helsing%C3%B8r/data=!4m2!3m1!1s0x1:0x2',
      ),
      'https://nominatim.openstreetmap.org/': answer(
        200,
        JSON.stringify([{ lat: '56.04', lon: '12.62', display_name: 'Kronborg' }]),
      ),
    });
    expect(await lookUp('https://maps.app.goo.gl/named', { googleKey: null, send, osmGapMs: 0 })).toEqual({
      source: 'openstreetmap',
      found: [{ lat: 56.04, lng: 12.62, address: 'Kronborg' }],
    });
    expect(sent[1]?.url).toContain(encodeURIComponent('Kronborg Slot, Kronborg 1B, 3000 Helsingør'));
  });

  it('refuses a short link that leads elsewhere, and a link without a pin', async () => {
    const { send } = fake({ 'https://maps.app.goo.gl/bad': answer(302, null, 'https://evil.example/x') });
    await expect(lookUp('https://maps.app.goo.gl/bad', { googleKey: null, send })).rejects.toThrow(LookupError);
    await expect(lookUp('https://www.google.com/maps/@24.7,46.6,17z', { googleKey: null, send })).rejects.toThrow(
      'no exact pin',
    );
  });
});

describe('address lookup', () => {
  it('uses Google with the key, and says when Google refuses it', async () => {
    const ok = fake({
      'https://maps.googleapis.com/': answer(
        200,
        JSON.stringify({
          status: 'OK',
          results: [{ formatted_address: 'King Fahd Rd, Riyadh', geometry: { location: { lat: 24.7, lng: 46.6 } } }],
        }),
      ),
    });
    expect(await lookUp('King Fahd Road, Riyadh', { googleKey: 'k1', send: ok.send })).toEqual({
      source: 'google',
      found: [{ lat: 24.7, lng: 46.6, address: 'King Fahd Rd, Riyadh' }],
    });
    expect(ok.sent[0]?.url).toContain('address=King%20Fahd%20Road%2C%20Riyadh');
    const denied = fake({ 'https://maps.googleapis.com/': answer(200, JSON.stringify({ status: 'REQUEST_DENIED' })) });
    await expect(lookUp('x', { googleKey: 'bad', send: denied.send })).rejects.toThrow('refused the key');
  });

  it('uses OpenStreetMap without a key, with an identifying User-Agent, and finds nothing as nothing', async () => {
    const osm = fake({
      'https://nominatim.openstreetmap.org/': answer(
        200,
        JSON.stringify([
          { lat: '24.7', lon: '46.6', display_name: 'A' },
          { lat: '24.8', lon: '46.7', display_name: 'B' },
        ]),
      ),
    });
    const found = await lookUp('Olaya Street', { googleKey: null, send: osm.send, osmGapMs: 0 });
    expect(found).toEqual({
      source: 'openstreetmap',
      found: [
        { lat: 24.7, lng: 46.6, address: 'A' },
        { lat: 24.8, lng: 46.7, address: 'B' },
      ],
    });
    expect(osm.sent[0]?.headers['user-agent']).toMatch(/^Yana\//);
    // One building listed twice, a few meters apart, is one match.
    const twice = fake({
      'https://nominatim.openstreetmap.org/': answer(
        200,
        JSON.stringify([
          { lat: '24.71138', lon: '46.67435', display_name: 'Tower' },
          { lat: '24.71135', lon: '46.67441', display_name: 'Tower entrance' },
        ]),
      ),
    });
    expect((await lookUp('Tower', { googleKey: null, send: twice.send, osmGapMs: 0 })).found).toEqual([
      { lat: 24.71138, lng: 46.67435, address: 'Tower' },
    ]);
    const none = fake({ 'https://nominatim.openstreetmap.org/': answer(200, '[]') });
    expect((await lookUp('nowhere', { googleKey: null, send: none.send, osmGapMs: 0 })).found).toEqual([]);
  });

  it('turns an unreachable service into a sentence for the person', async () => {
    const send: Send = async () => {
      throw new Error('ECONNREFUSED');
    };
    await expect(lookUp('Olaya Street', { googleKey: null, send, osmGapMs: 0 })).rejects.toThrow(
      'could not be reached',
    );
  });
});
