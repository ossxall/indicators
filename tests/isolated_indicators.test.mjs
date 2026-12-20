import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';

import { Functions } from '../talib/ta_codegen/output/ts/library/src/abstract/index.ts';
import { OptInputType } from '../talib/ta_codegen/output/ts/library/src/abstract/flags.ts';
import { series, specs } from '../talib/ta_codegen/output/ts/library/test/corpus.ts';

const INPUT_SERIES = {
  real: 'inReal',
  real0: 'inReal0',
  real1: 'inReal1',
  periods: 'inPeriods',
  'prices.open': 'inOpen',
  'prices.high': 'inHigh',
  'prices.low': 'inLow',
  'prices.close': 'inClose',
  'prices.volume': 'inVolume',
};

const RANGE = { startIdx: 37, endIdx: 495 };
const DATA_LENGTH = RANGE.endIdx + 17;

function normalizedName(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function longSeries(seed) {
  const first = series(seed);
  const second = series(seed + 1);
  return Object.fromEntries(
    Object.keys(first).map((key) => {
      const values = new Float64Array(first[key].length + second[key].length);
      values.set(first[key]);
      values.set(second[key], first[key].length);
      return [key, values];
    }),
  );
}

function optionCases(info) {
  const cases = [{ label: 'defaults', values: {} }];

  for (const parameter of info.optInputs) {
    if (
      parameter.type === OptInputType.INTEGER_LIST ||
      parameter.type === OptInputType.REAL_LIST
    ) {
      for (const value of parameter.values) {
        cases.push({
          label: `${parameter.key}=${value.name}`,
          values: { [parameter.key]: value.value },
        });
      }
      continue;
    }

    for (const [label, value] of [
      ['suggestedStart', parameter.suggestedStart],
      ['suggestedEnd', parameter.suggestedEnd],
    ]) {
      if (Number.isFinite(value) && !Object.is(value, parameter.defaultValue)) {
        cases.push({
          label: `${parameter.key}=${label}:${value}`,
          values: { [parameter.key]: value },
        });
      }
    }
  }

  return cases;
}

function outcome(fn, args) {
  try {
    return { value: fn(...args) };
  } catch (error) {
    return { error };
  }
}

function compareValues(expected, actual, label) {
  if (ArrayBuffer.isView(expected)) {
    assert.ok(ArrayBuffer.isView(actual), `${label}: expected a typed array`);
    assert.equal(actual.constructor, expected.constructor, `${label}: array type`);
    assert.equal(actual.length, expected.length, `${label}: array length`);
    const expectedBytes = Buffer.from(
      expected.buffer,
      expected.byteOffset,
      expected.byteLength,
    );
    const actualBytes = Buffer.from(
      actual.buffer,
      actual.byteOffset,
      actual.byteLength,
    );
    assert.ok(actualBytes.equals(expectedBytes), `${label}: output bits differ`);
    return;
  }

  if (expected !== null && typeof expected === 'object') {
    assert.ok(actual !== null && typeof actual === 'object', `${label}: result shape`);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${label}: keys`);
    for (const key of Object.keys(expected)) {
      compareValues(expected[key], actual[key], `${label}.${key}`);
    }
    return;
  }

  assert.deepEqual(actual, expected, label);
}

function compareOutcomes(expected, actual, label) {
  if (expected.error !== undefined) {
    assert.ok(actual.error !== undefined, `${label}: isolated copy did not throw`);
    assert.equal(actual.error.name, expected.error.name, `${label}: error name`);
    assert.equal(actual.error.code, expected.error.code, `${label}: error code`);
    assert.equal(actual.error.message, expected.error.message, `${label}: error message`);
    return false;
  }

  assert.equal(actual.error, undefined, `${label}: isolated copy threw`);
  compareValues(expected.value, actual.value, label);
  return true;
}

function makeInputs(spec, data) {
  const inputParams = spec.params.filter((parameter) => parameter.kind === 'input');
  const inputs = inputParams.map((parameter) => {
    const key = INPUT_SERIES[parameter.key];
    assert.ok(key !== undefined, `${spec.name}: no test series for ${parameter.key}`);
    return data[key];
  });
  return { inputParams, values: spec.args(inputs) };
}

function compareStreamState(expected, actual, label) {
  const expectedRange = expected.outRange();
  const actualRange = actual.outRange();
  assert.equal(actualRange.begIdx, expectedRange.begIdx, `${label}: stream begIdx`);
  assert.equal(actualRange.count, expectedRange.count, `${label}: stream count`);
  compareValues(expected.value(), actual.value(), `${label}: stream value`);
}

test('all isolated indicators match the generated TypeScript library', async () => {
  const rows = specs();
  const infos = new Map(
    Functions.all().map((info) => [normalizedName(info.name), info]),
  );
  assert.equal(rows.length, 250, 'unexpected number of generated function modules');

  let comparedCalls = 0;

  for (let index = 0; index < rows.length; index += 1) {
    const spec = rows[index];
    const info = infos.get(normalizedName(spec.name));
    assert.ok(info !== undefined, `${spec.name}: no abstract metadata`);

    const isolated = await import(`../ts/${spec.name}/index.ts`);
    const batchName = spec.api.batch.name;
    const lookbackName = spec.api.lookback.name;
    const shiftName = spec.api.shift.name;
    const openName = spec.api.open.name;
    const isolatedBatch = isolated[batchName];
    const isolatedLookback = isolated[lookbackName];
    const isolatedShift = isolated[shiftName];
    const isolatedOpen = isolated[openName];

    assert.equal(typeof isolatedBatch, 'function', `${spec.name}: missing ${batchName}`);
    assert.equal(typeof isolatedLookback, 'function', `${spec.name}: missing ${lookbackName}`);
    assert.equal(typeof isolatedShift, 'function', `${spec.name}: missing ${shiftName}`);
    assert.equal(typeof isolatedOpen, 'function', `${spec.name}: missing ${openName}`);

    const data = longSeries(20261220 + index);
    const { inputParams, values: inputArgs } = makeInputs(spec, data);
    const cases = optionCases(info);

    for (const optionCase of cases) {
      for (const range of [{}, RANGE]) {
        const options = { ...optionCase.values, ...range };
        const callArgs = Object.keys(options).length === 0
          ? inputArgs
          : [...inputArgs, options];
        const label = `${spec.name} ${optionCase.label} ${JSON.stringify(range)}`;

        const source = outcome(spec.api.batch, callArgs);
        const copy = outcome(isolatedBatch, callArgs);
        if (compareOutcomes(source, copy, `${label}: batch`)) comparedCalls += 1;

        const lookbackArgs = Object.keys(optionCase.values).length === 0
          ? []
          : [optionCase.values];
        compareOutcomes(
          outcome(spec.api.lookback, lookbackArgs),
          outcome(isolatedLookback, lookbackArgs),
          `${label}: lookback`,
        );

        for (let outputIndex = 0; outputIndex < info.outputs.length; outputIndex += 1) {
          const shiftArgs = [outputIndex, ...lookbackArgs];
          compareOutcomes(
            outcome(spec.api.shift, shiftArgs),
            outcome(isolatedShift, shiftArgs),
            `${label}: display shift ${outputIndex}`,
          );
        }
      }
    }

    const defaultOptions = {};
    const sourceStream = outcome(spec.api.open, [...inputArgs, defaultOptions]);
    const copiedStream = outcome(isolatedOpen, [...inputArgs, defaultOptions]);
    if (sourceStream.error !== undefined) {
      compareOutcomes(sourceStream, copiedStream, `${spec.name}: open`);
    } else {
      assert.equal(copiedStream.error, undefined, `${spec.name}: isolated open threw`);
      const sourceHandle = sourceStream.value;
      const copiedHandle = copiedStream.value;
      compareStreamState(sourceHandle, copiedHandle, `${spec.name}: opened`);

      for (const barIndex of [17, 18]) {
        const bar = inputParams.map((parameter) => data[INPUT_SERIES[parameter.key]][barIndex]);
        const updateArgs = bar;
        const expectedUpdate = outcome(sourceHandle.update.bind(sourceHandle), updateArgs);
        const actualUpdate = outcome(copiedHandle.update.bind(copiedHandle), updateArgs);
        compareOutcomes(expectedUpdate, actualUpdate, `${spec.name}: update ${barIndex}`);
        compareStreamState(sourceHandle, copiedHandle, `${spec.name}: updated ${barIndex}`);

        const sourceBeforePeek = sourceHandle.outRange();
        const copiedBeforePeek = copiedHandle.outRange();
        const expectedPeek = outcome(sourceHandle.peek.bind(sourceHandle), bar);
        const actualPeek = outcome(copiedHandle.peek.bind(copiedHandle), bar);
        compareOutcomes(expectedPeek, actualPeek, `${spec.name}: peek ${barIndex}`);
        assert.deepEqual(sourceHandle.outRange(), sourceBeforePeek);
        assert.deepEqual(copiedHandle.outRange(), copiedBeforePeek);
        compareStreamState(sourceHandle, copiedHandle, `${spec.name}: peeked ${barIndex}`);
      }
    }

    const outputParams = spec.params.filter((parameter) => parameter.kind === 'output');
    const sourceBuffers = outputParams.map((parameter) => {
      const buffer = parameter.int32
        ? new Int32Array(DATA_LENGTH)
        : new Float64Array(DATA_LENGTH);
      buffer.fill(parameter.int32 ? 0x5a5a : 123.25);
      return buffer;
    });
    const copiedBuffers = outputParams.map((parameter) => {
      const buffer = parameter.int32
        ? new Int32Array(DATA_LENGTH)
        : new Float64Array(DATA_LENGTH);
      buffer.fill(parameter.int32 ? 0x5a5a : 123.25);
      return buffer;
    });
    const withBuffers = (buffers) => ({
      ...Object.fromEntries(outputParams.map((parameter, i) => [parameter.key, buffers[i]])),
      startIdx: RANGE.startIdx,
      endIdx: RANGE.endIdx,
    });
    const bufferedSource = outcome(spec.api.batch, [
      ...inputArgs,
      withBuffers(sourceBuffers),
    ]);
    const bufferedCopy = outcome(isolatedBatch, [
      ...inputArgs,
      withBuffers(copiedBuffers),
    ]);
    compareOutcomes(bufferedSource, bufferedCopy, `${spec.name}: caller buffers`);

    if (bufferedSource.error === undefined) {
      for (let i = 0; i < outputParams.length; i += 1) {
        const key = outputParams[i].result;
        assert.equal(bufferedSource.value[key].buffer, sourceBuffers[i].buffer);
        assert.equal(bufferedCopy.value[key].buffer, copiedBuffers[i].buffer);
        const sourceBytes = Buffer.from(sourceBuffers[i].buffer);
        const copiedBytes = Buffer.from(copiedBuffers[i].buffer);
        assert.ok(copiedBytes.equals(sourceBytes), `${spec.name}: caller buffer ${key} differs`);
      }
    }
  }

  assert.ok(comparedCalls >= rows.length, 'batch parity did not cover every indicator');
});
