import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import { LIVE_API_URL, LIVE_HTTP_TIMEOUT_MS, LiveApi } from './live-api';

describe('LiveApi: limite de tempo dos GETs', () => {
  let http: HttpTestingController;
  let api: LiveApi;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(LiveApi);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('evento, bateria e geral do dia desistem depois de 10 s sem resposta e cancelam o pedido', async () => {
    const calls = [
      { promise: api.event('ev-1'), url: `${LIVE_API_URL}/events/ev-1` },
      { promise: api.heat('h-1'), url: `${LIVE_API_URL}/heats/h-1` },
      { promise: api.day('ev-1', 'cat-1'), url: `${LIVE_API_URL}/events/ev-1/categories/cat-1/day` },
    ];
    const results = calls.map((c) => c.promise.catch((err: unknown) => err));
    const requests = calls.map((c) => http.expectOne(c.url));

    await vi.advanceTimersByTimeAsync(LIVE_HTTP_TIMEOUT_MS - 1);
    expect(requests.every((r) => !r.cancelled)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    for (const err of await Promise.all(results)) expect(err).toBeInstanceOf(TimeoutError);
    expect(requests.every((r) => r.cancelled)).toBe(true);
  });

  it('resposta dentro do limite chega normalmente', async () => {
    const promise = api.event('ev-1');
    await vi.advanceTimersByTimeAsync(LIVE_HTTP_TIMEOUT_MS - 1);
    http.expectOne(`${LIVE_API_URL}/events/ev-1`).flush({ id: 'ev-1' });
    await expect(promise).resolves.toEqual({ id: 'ev-1' });
  });
});
