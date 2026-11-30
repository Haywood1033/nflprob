const test = require('node:test');
const assert = require('node:assert');
const { summarizeGameHours, weatherCode } = require('../lib/weather.js');

test('weather: rain showers read as rain, not thunderstorms', () => {
  assert.equal(weatherCode(80), 'Rain');
  assert.equal(weatherCode(82), 'Heavy rain');
  assert.equal(weatherCode(85), 'Snow');
  assert.equal(weatherCode(95), 'Thunderstorm');
  assert.equal(weatherCode(3), 'Cloudy');
});

test('weather: the whole game counts, not just the kickoff hour', () => {
  const hourly = {
    time: ['a', 'b', 'c', 'd', 'e', 'f'],
    temperature_2m: [50, 48, 47, 46, 45, 44],
    wind_speed_10m: [8, 12, 20, 9, 30, 30],
    wind_direction_10m: [270, 270, 180, 270, 0, 0],
    weather_code: [1, 2, 63, 3, 95, 95],
    precipitation: [0, 0.5, 6, 2, 9, 9],
    precipitation_probability: [10, 30, 85, 60, 99, 99],
  };
  const w = summarizeGameHours(hourly, 0);
  assert.equal(w.t, 50);
  assert.equal(w.s, 'Rain');      // worst of hours 0-3; hour 4 is after the game
  assert.equal(w.w, 20);
  assert.equal(w.c, 'S');
  assert.equal(w.pop, 85);
  assert.equal(w.rain, 0.33);     // 8.5 mm
});
