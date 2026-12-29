const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const sinon = require('sinon');
const Forecast = require('../build/cjs/forecast');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2027, 5, 1, 8);

/** Intervals of the same length, one after another */
const series = (start, step, values) =>
    values.map((value, i) => ({ start: start + i * step, end: start + (i + 1) * step, value }));

const forecast = (changes = {}) => ({
    issuedAt: NOW - HOUR,
    expiresAt: NOW + 6 * HOUR,
    unit: 'W',
    points: series(NOW, HOUR, [500, 1500, 1000]),
    ...changes,
});

const hasCode = code => error => error.name === 'ForecastError' && error.code === code;

/** The few methods of an adapter that the module uses. Every access takes a moment, as in reality */
function createAdapter(namespace = 'demo.0') {
    const adapter = {
        namespace,
        states: {},
        objects: {},
        writes: 0,
        getStateAsync: async id => {
            await new Promise(resolve => setImmediate(resolve));
            return adapter.states[`${namespace}.${id}`];
        },
        getForeignStateAsync: async (id, options) => {
            if (options?.user) {
                throw new Error('permissionError');
            }
            return adapter.states[id];
        },
        setObjectNotExistsAsync: async (id, obj) => {
            adapter.objects[`${namespace}.${id}`] ??= obj;
        },
        setStateAsync: async (id, val, ack) => {
            await new Promise(resolve => setImmediate(resolve));
            adapter.states[`${namespace}.${id}`] = { val, ack };
            adapter.writes++;
        },
    };
    return adapter;
}

describe('forecast', () => {
    let clock;
    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });
    afterEach(() => clock.restore());

    it('can be loaded without js-controller, e.g. in the browser', () => {
        for (const file of ['cjs/forecast.js', 'esm/forecast.js']) {
            const code = require('node:fs').readFileSync(`${__dirname}/../build/${file}`, 'utf8');
            assert.doesNotMatch(code, /\brequire\(|^import .*from|^import '/m);
        }
        const script = 'import("@iobroker/adapter-core/forecast").then(m => console.log(m.FORECAST_ROLE))';
        const out = execFileSync(process.execPath, ['-e', script], { cwd: `${__dirname}/..`, encoding: 'utf8' });
        assert.equal(out.trim(), 'json.forecast');
    });

    describe('checkForecast', () => {
        it('returns only the known attributes', () => {
            const points = [{ start: NOW, end: NOW + HOUR, value: 1, color: 'red' }];
            assert.deepEqual(Forecast.checkForecast({ ...forecast({ points }), extra: 1 }), {
                issuedAt: NOW - HOUR,
                expiresAt: NOW + 6 * HOUR,
                unit: 'W',
                points: [{ start: NOW, end: NOW + HOUR, value: 1 }],
            });
        });

        const [a, b] = series(NOW, HOUR, [1, 2]);
        const seconds = NOW / 1000;
        const wrong = {
            'no object': null,
            'no points': forecast({ points: undefined }),
            'unit missing': forecast({ unit: undefined }),
            'unit too long': forecast({ unit: 'x'.repeat(21) }),
            'expired before it was issued': forecast({ expiresAt: NOW - HOUR }),
            'issuedAt as text': forecast({ issuedAt: new Date(NOW).toISOString() }),
            'issuedAt in seconds': forecast({ issuedAt: seconds }),
            'point is null': forecast({ points: [null] }),
            'point in seconds': forecast({ points: [{ start: seconds, end: seconds + 3600, value: 1 }] }),
            'end before start': forecast({ points: [{ start: a.end, end: a.start, value: 1 }] }),
            'empty interval': forecast({ points: [{ start: NOW, end: NOW, value: 1 }] }),
            'value null': forecast({ points: [{ ...a, value: null }] }),
            'value NaN': forecast({ points: [{ ...a, value: NaN }] }),
            'value as text': forecast({ points: [{ ...a, value: '5' }] }),
            'wrong order': forecast({ points: [b, a] }),
            overlapping: forecast({ points: [a, { ...b, start: b.start - 1 }] }),
            'twice the same interval': forecast({ points: [a, a] }),
            'too many intervals': forecast({ points: series(NOW, MINUTE, new Array(1501).fill(0)) }),
        };
        for (const [name, data] of Object.entries(wrong)) {
            it(`refuses: ${name}`, () => assert.throws(() => Forecast.checkForecast(data), hasCode('invalid')));
        }

        it('accepts 0, negative values, a gap, no points and the maximal number of intervals', () => {
            Forecast.checkForecast(forecast({ points: series(NOW, HOUR, [0, -5.5]) }));
            Forecast.checkForecast(forecast({ points: [a, { ...b, start: b.start + 1 }] }));
            Forecast.checkForecast(forecast({ points: [] }));
            Forecast.checkForecast(forecast({ points: series(NOW, MINUTE, new Array(1500).fill(0)) }));
        });
    });

    describe('parseForecast', () => {
        it('reads what was written', () => {
            const stored = { version: 1, ...forecast() };
            assert.deepEqual(Forecast.parseForecast(JSON.stringify(stored)), stored);
        });
        for (const value of [undefined, null, 5, '', 'text', '[]', '{}', 'null', '[{"t":1,"y":2}]', '{"version":1}']) {
            it(`is not a forecast: ${JSON.stringify(value)}`, () =>
                assert.throws(() => Forecast.parseForecast(value), hasCode('noForecast')));
        }
        it('refuses a newer format', () =>
            assert.throws(() => Forecast.parseForecast('{"version":2}'), hasCode('unsupportedVersion')));
    });

    describe('selectForecast', () => {
        const select = (start, end, data = forecast()) => Forecast.selectForecast(data, { start, end });

        it('returns the original intervals that overlap with the window', () => {
            const result = select(NOW + 30 * MINUTE, NOW + 90 * MINUTE);
            assert.equal(result.status, 'ok');
            assert.deepEqual(result.points, forecast().points.slice(0, 2));
            assert.equal(result.unit, 'W');
            assert.equal(result.issuedAt, NOW - HOUR);
        });
        it('start is inclusive, end is exclusive', () => {
            assert.deepEqual(select(NOW + HOUR, NOW + 2 * HOUR).points, [forecast().points[1]]);
        });
        it('takes now and the end of the forecast by default', () => {
            const result = Forecast.selectForecast(forecast());
            assert.deepEqual([result.start, result.end, result.status], [NOW, NOW + 3 * HOUR, 'ok']);
        });
        it('tells gap, late begin, early end and no values apart from a complete window', () => {
            const [first, second, third] = forecast().points;
            assert.equal(select(NOW, NOW + 3 * HOUR, forecast({ points: [first, third] })).status, 'incomplete');
            assert.equal(select(NOW - 1, NOW + HOUR).status, 'incomplete');
            assert.equal(select(NOW, NOW + 3 * HOUR + 1).status, 'incomplete');
            assert.equal(select(second.start, second.end, forecast({ points: [first, third] })).status, 'empty');
            assert.equal(select(NOW, NOW + HOUR, forecast({ points: [] })).status, 'empty');
            assert.equal(Forecast.selectForecast(forecast({ points: [] })).status, 'empty');
            assert.equal(Forecast.selectForecast(forecast({ points: series(NOW - HOUR, HOUR, [1]) })).status, 'empty');
        });
        it('is expired from expiresAt on, but still complete', () => {
            assert.equal(select(NOW, NOW + HOUR, forecast({ expiresAt: NOW + 1 })).expired, false);
            const result = select(NOW, NOW + HOUR, forecast({ expiresAt: NOW }));
            assert.deepEqual([result.expired, result.status], [true, 'ok']);
        });
        it('refuses a wrong window', () => {
            assert.throws(() => select(NOW + HOUR, NOW), hasCode('invalid'));
            assert.throws(() => select(NOW, NOW), hasCode('invalid'));
            assert.throws(() => select(NOW / 1000, NOW / 1000 + 1), hasCode('invalid'));
        });
    });

    describe('setForecast and getForecast', () => {
        const ID = 'pv.power';
        const read = adapter => Forecast.parseForecast(adapter.states['demo.0.pv.power'].val);

        it('creates the state and can be read by the full ID', async () => {
            const adapter = createAdapter();
            assert.equal(await Forecast.setForecast(adapter, ID, forecast(), { name: 'PV' }), 'stored');
            assert.deepEqual(adapter.objects, {
                'demo.0.pv.power': {
                    type: 'state',
                    common: { name: 'PV', type: 'string', role: 'json.forecast', read: true, write: false },
                    native: {},
                },
            });
            assert.equal(adapter.states['demo.0.pv.power'].ack, true);

            const result = await Forecast.getForecast(adapter, 'demo.0.pv.power', { start: NOW, end: NOW + HOUR });
            assert.deepEqual([result.status, result.points], ['ok', [forecast().points[0]]]);
        });
        it('takes the full ID of an own state too', async () => {
            const adapter = createAdapter();
            await Forecast.setForecast(adapter, 'demo.0.pv.power', forecast());
            assert.deepEqual(Object.keys(adapter.states), ['demo.0.pv.power']);
        });
        it('writes only the state of the forecast, also with the ID of another adapter', async () => {
            const adapter = createAdapter();
            adapter.states['demo.0.pv.current'] = { val: 5, ts: 1 };
            await Forecast.setForecast(adapter, 'other.0.power', forecast());
            assert.deepEqual(Object.keys(adapter.states), ['demo.0.pv.current', 'demo.0.other.0.power']);
            assert.deepEqual(adapter.states['demo.0.pv.current'], { val: 5, ts: 1 });
        });
        it('replaces all intervals by a newer forecast', async () => {
            const adapter = createAdapter();
            await Forecast.setForecast(adapter, ID, forecast());
            const newer = forecast({ issuedAt: NOW, points: series(NOW + 5 * HOUR, HOUR, [7]) });
            assert.equal(await Forecast.setForecast(adapter, ID, newer), 'stored');
            assert.deepEqual(read(adapter).points, newer.points);
        });
        it('drops an older one and accepts the same one again, both without writing', async () => {
            const adapter = createAdapter();
            await Forecast.setForecast(adapter, ID, forecast());
            assert.equal(await Forecast.setForecast(adapter, ID, forecast({ issuedAt: NOW - 2 * HOUR })), 'outdated');
            assert.equal(await Forecast.setForecast(adapter, ID, forecast()), 'unchanged');
            assert.equal(adapter.writes, 1);
        });
        it('keeps the stored forecast if the new one is invalid or a conflict', async () => {
            const adapter = createAdapter();
            await Forecast.setForecast(adapter, ID, forecast());
            const before = adapter.states['demo.0.pv.power'].val;
            const conflict = forecast({ points: series(NOW, HOUR, [1]) });
            await assert.rejects(Forecast.setForecast(adapter, ID, conflict), hasCode('conflict'));
            await assert.rejects(Forecast.setForecast(adapter, ID, forecast({ unit: 'kW' })), hasCode('conflict'));
            await assert.rejects(Forecast.setForecast(adapter, ID, forecast({ unit: 5 })), hasCode('invalid'));
            assert.equal(adapter.states['demo.0.pv.power'].val, before);
        });
        it('a wrong clock of the source does not block later forecasts', async () => {
            const adapter = createAdapter();
            const future = { issuedAt: NOW + 2 * HOUR, expiresAt: NOW + 9 * HOUR };
            await assert.rejects(Forecast.setForecast(adapter, ID, forecast(future)), hasCode('invalid'));
            // e.g. the clock of the host was wrong as it was stored
            adapter.states['demo.0.pv.power'] = { val: JSON.stringify({ version: 1, ...forecast(future) }) };
            assert.equal(await Forecast.setForecast(adapter, ID, forecast()), 'stored');
        });
        it('replaces a value that is not a forecast', async () => {
            const adapter = createAdapter();
            adapter.states['demo.0.pv.power'] = { val: '{broken' };
            assert.equal(await Forecast.setForecast(adapter, ID, forecast()), 'stored');
        });
        it('parallel calls: the newest one wins, in any order, and an error does not stop the others', async () => {
            const adapter = createAdapter();
            const at = (minutes, value) =>
                Forecast.setForecast(
                    adapter,
                    ID,
                    forecast({ issuedAt: NOW - minutes * MINUTE, points: series(NOW, HOUR, [value]) }),
                );
            const results = await Promise.allSettled([at(30, 1), at(10, 2), at(10, 3), at(20, 4), at(5, 5), at(40, 6)]);
            assert.deepEqual(
                results.map(result => result.value ?? result.reason.code),
                ['stored', 'stored', 'conflict', 'outdated', 'stored', 'outdated'],
            );
            assert.equal(read(adapter).points[0].value, 5);
        });
        it('has different errors for a missing state, another content and missing rights', async () => {
            const adapter = createAdapter();
            adapter.states['demo.0.other'] = { val: 5 };
            await assert.rejects(Forecast.getForecast(adapter, 'demo.0.missing'), hasCode('notFound'));
            await assert.rejects(Forecast.getForecast(adapter, 'demo.0.other'), hasCode('noForecast'));
            await assert.rejects(
                Forecast.getForecast(adapter, 'demo.0.other', { user: 'system.user.guest' }),
                hasCode('noPermission'),
            );
        });
        it('does not hide other errors', async () => {
            const adapter = createAdapter();
            adapter.getForeignStateAsync = async () => {
                throw new Error('DB closed');
            };
            await assert.rejects(Forecast.getForecast(adapter, 'demo.0.x'), /DB closed/);
        });
    });

    describe('getForecastEnergy', () => {
        const energy = (start, end, data = forecast(), options = undefined) =>
            Forecast.getForecastEnergy(data, { start, end }, options);

        it('500, 1500 and 1000 W: the last two hours are 2500 Wh', () => {
            assert.deepEqual(energy(NOW + HOUR, NOW + 3 * HOUR), { value: 2500, unit: 'Wh' });
        });
        it('a gap of five minutes makes this window invalid', () => {
            const points = forecast().points;
            points[1].end -= 5 * MINUTE;
            assert.equal(energy(NOW + HOUR, NOW + 3 * HOUR, forecast({ points })), null);
            assert.equal(energy(NOW, NOW + HOUR, forecast({ points })).value, 500);
        });
        it('counts the part of an interval, for power and for energy', () => {
            assert.equal(energy(NOW + 30 * MINUTE, NOW + 90 * MINUTE).value, 1000);
            const wh = forecast({ unit: 'kWh', points: series(NOW, 2 * HOUR, [4]) });
            assert.deepEqual(energy(NOW, NOW + 30 * MINUTE, wh), { value: 1, unit: 'kWh' });
        });
        it('quarters of an hour', () => {
            const data = forecast({ unit: 'kW', points: series(NOW, 15 * MINUTE, [1, 2, 3, 4]) });
            assert.deepEqual(energy(NOW, NOW + HOUR, data), { value: 2.5, unit: 'kWh' });
        });
        it('is null outside of the forecast and if it is expired', () => {
            assert.equal(energy(NOW - 1, NOW + HOUR), null);
            assert.equal(energy(NOW + 2 * HOUR, NOW + 4 * HOUR), null);
            assert.equal(energy(NOW, NOW + HOUR, forecast({ points: [] })), null);
            const expired = forecast({ expiresAt: NOW });
            assert.equal(energy(NOW, NOW + HOUR, expired), null);
            assert.equal(energy(NOW, NOW + HOUR, expired, { allowExpired: true }).value, 500);
        });
        it('needs a unit of power or energy', () => {
            assert.throws(() => energy(NOW, NOW + HOUR, forecast({ unit: '°C' })), hasCode('unit'));
        });
        it('the days of the clock change have 23 and 25 hours', () => {
            const local = (month, day) => {
                // midnight in Berlin, without depending on the time zone of the computer
                const offset = month === 3 ? (day <= 28 ? 1 : 2) : day <= 31 && month === 10 ? 2 : 1;
                return Date.UTC(2027, month - 1, day) - offset * HOUR;
            };
            for (const [start, end, hours] of [
                [local(3, 28), local(3, 29), 23],
                [local(10, 31), local(11, 1), 25],
            ]) {
                const data = forecast({ points: series(start, HOUR, new Array(hours).fill(100)) });
                const options = { allowExpired: true };
                assert.equal(energy(start, end, data, options).value, hours * 100);
                assert.equal(Forecast.selectForecast(data, { start, end }).status, 'ok');
            }
        });
    });

    describe('findForecastWindow', () => {
        const find = (options, data = forecast()) => Forecast.findForecastWindow(data, { find: 'max', ...options });
        const hours = found => found && [(found.start - NOW) / HOUR, (found.end - NOW) / HOUR, found.value];

        it('finds the two hours with the most power and with the least', () => {
            assert.deepEqual(hours(find({ duration: 2 * HOUR })), [1, 3, 1250]);
            assert.deepEqual(hours(find({ duration: 2 * HOUR, find: 'min' })), [0, 2, 1000]);
        });
        it('the earliest of equal windows wins, also with rounding errors', () => {
            const same = forecast({ points: series(NOW, HOUR, [1, 2, 1, 2, 1]) });
            assert.deepEqual(hours(find({ duration: 2 * HOUR }, same)), [0, 2, 1.5]);
            assert.deepEqual(hours(find({ duration: 2 * HOUR, find: 'min' }, same)), [0, 2, 1.5]);
            // the same three values in another order: the sums differ in the last digit
            const max = forecast({ points: series(NOW, HOUR, [0.1, 1.1, 2.2, 0.1]) });
            assert.equal(find({ duration: 3 * HOUR }, max).start, NOW);
            const min = forecast({ points: series(NOW, HOUR, [1.1, 2.2, 0.3, 1.1]) });
            assert.equal(find({ duration: 3 * HOUR, find: 'min' }, min).start, NOW);
        });
        it('a window can begin within an interval', () => {
            const data = forecast({ points: series(NOW, HOUR, [0, 100, 60]) });
            assert.deepEqual(hours(find({ duration: 1.5 * HOUR }, data)).slice(0, 2), [1, 2.5]);
            const reverse = forecast({ points: series(NOW, HOUR, [60, 100, 0]) });
            assert.deepEqual(hours(find({ duration: 1.5 * HOUR }, reverse)).slice(0, 2), [0.5, 2]);
        });
        it('does not start in the past and keeps to the limits', () => {
            const data = forecast({ points: series(NOW - 2 * HOUR, HOUR, [9, 9, 1, 2, 3]) });
            assert.deepEqual(hours(find({ duration: HOUR }, data)), [2, 3, 3]);
            assert.deepEqual(hours(find({ duration: HOUR, end: NOW + 2 * HOUR }, data)), [1, 2, 2]);
            assert.deepEqual(hours(find({ duration: HOUR, start: NOW - 2 * HOUR }, data)), [-2, -1, 9]);
        });
        it('never spans a gap', () => {
            const points = [...series(NOW, HOUR, [100]), ...series(NOW + 2 * HOUR, HOUR, [90, 1])];
            assert.deepEqual(hours(find({ duration: 2 * HOUR }, forecast({ points }))), [2, 4, 45.5]);
            assert.equal(find({ duration: 3 * HOUR }, forecast({ points })), null);
        });
        it('is null if the forecast is expired, empty or too short', () => {
            assert.equal(find({ duration: HOUR }, forecast({ expiresAt: NOW })), null);
            assert.ok(find({ duration: HOUR, allowExpired: true }, forecast({ expiresAt: NOW })));
            assert.equal(find({ duration: HOUR }, forecast({ points: [] })), null);
            assert.equal(find({ duration: 4 * HOUR }), null);
        });
        it('compares the amounts for a forecast of energy, with intervals of different length', () => {
            const points = [
                { start: NOW, end: NOW + 2 * HOUR, value: 3 },
                { start: NOW + 2 * HOUR, end: NOW + 3 * HOUR, value: 2 },
            ];
            assert.deepEqual(hours(find({ duration: HOUR }, forecast({ unit: 'kWh', points }))), [2, 3, 2]);
        });
        it('gives the same as trying every minute', () => {
            let seed = 1;
            const random = max => (seed = (seed * 48271) % 2147483647) % max;
            for (let run = 0; run < 40; run++) {
                let start = NOW - 30 * MINUTE;
                const points = [];
                for (let i = 0; i < 12; i++) {
                    start += random(6) ? 0 : 10 * MINUTE;
                    const end = start + [15, 30, 60][random(3)] * MINUTE;
                    points.push({ start, end, value: random(5) - 1 });
                    start = end;
                }
                const data = forecast({ unit: run % 2 ? 'W' : 'Wh', points });
                const duration = [10, 45, 90][run % 3] * MINUTE;
                for (const what of ['max', 'min']) {
                    let best = null;
                    for (let t = NOW; t + duration <= start; t += MINUTE) {
                        const sum = Forecast.getForecastEnergy(data, { start: t, end: t + duration })?.value;
                        const better = what === 'max' ? sum > best?.sum + 1e-9 : sum < best?.sum - 1e-9;
                        if (sum !== undefined && (!best || better)) {
                            best = { start: t, sum };
                        }
                    }
                    assert.equal(find({ duration, find: what }, data)?.start, best?.start, `run ${run} ${what}`);
                }
            }
        });
        it('refuses a wrong duration or direction', () => {
            for (const options of [{ duration: 0 }, { duration: 1.5 }, {}, { duration: HOUR, find: 'best' }]) {
                assert.throws(() => find(options), hasCode('invalid'));
            }
        });
    });
});
