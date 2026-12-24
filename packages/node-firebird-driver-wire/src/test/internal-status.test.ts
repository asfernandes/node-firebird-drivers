import { describe, expect, test } from 'vitest';

import { errorCodes, FbError } from 'node-firebird-driver';
import { statusArgument } from '../lib/constants';
import { assertSuccessfulResponse, parseStatusVector } from '../lib/status';

function int32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}

function statusVector(parts: readonly Buffer[]): Buffer {
  return Buffer.concat([...parts, int32(statusArgument.end)]);
}

function gds(code: number): Buffer[] {
  return [int32(statusArgument.gds), int32(code)];
}

function stringArgument(value: string): Buffer[] {
  const buffer = Buffer.from(value, 'utf8');
  return [int32(statusArgument.string), int32(buffer.length), buffer];
}

function cstringArgument(value: string): Buffer[] {
  const buffer = Buffer.from(value, 'utf8');
  return [int32(statusArgument.cstring), int32(buffer.length), buffer];
}

function interpretedArgument(value: string): Buffer[] {
  const buffer = Buffer.from(value, 'utf8');
  return [int32(statusArgument.interpreted), int32(buffer.length), buffer];
}

function warning(code: number): Buffer[] {
  return [int32(statusArgument.warning), int32(code)];
}

function numberArgument(value: number): Buffer[] {
  return [int32(statusArgument.number), int32(value)];
}

function expectFirebirdErrorMessage(buffer: Buffer, expectedMessage: string): void {
  const status = parseStatusVector(buffer);

  try {
    assertSuccessfulResponse(status, 'Firebird operation failed');
    throw new Error('Expected FbError.');
  } catch (error) {
    expect(error).toBeInstanceOf(FbError);
    expect((error as Error).message).toBe(expectedMessage);
  }
}

describe('Firebird status vectors', () => {
  test('formats cancelled operation from imported core metadata', () => {
    expectFirebirdErrorMessage(statusVector([...gds(errorCodes.CANCELLED)]), 'operation was cancelled');
  });

  test('formats multi-line Dynamic SQL token errors from imported core metadata', () => {
    const buffer = statusVector([
      ...gds(errorCodes.DSQL_ERROR),
      ...gds(errorCodes.SQLERR),
      ...numberArgument(-104),
      ...gds(errorCodes.DSQL_TOKEN_UNK_ERR),
      ...numberArgument(1),
      ...numberArgument(8),
      ...gds(errorCodes.RANDOM),
      ...stringArgument('select'),
    ]);
    expectFirebirdErrorMessage(
      buffer,
      'Dynamic SQL Error\n-SQL error code = -104\n-Token unknown - line 1, column 8\n-select',
    );

    let error: unknown;
    try {
      assertSuccessfulResponse(parseStatusVector(buffer), 'Firebird operation failed');
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(FbError);
    const fbError = error as FbError;
    expect(fbError.errors).toEqual([
      errorCodes.DSQL_ERROR,
      errorCodes.SQLERR,
      errorCodes.DSQL_TOKEN_UNK_ERR,
      errorCodes.RANDOM,
    ]);
    expect(fbError.status).toEqual([
      { type: 'error', code: errorCodes.DSQL_ERROR, args: [] },
      { type: 'error', code: errorCodes.SQLERR, args: [-104] },
      { type: 'error', code: errorCodes.DSQL_TOKEN_UNK_ERR, args: [1, 8] },
      { type: 'error', code: errorCodes.RANDOM, args: ['select'] },
    ]);
  });

  test('formats errors introduced after Firebird 3', () => {
    expectFirebirdErrorMessage(
      statusVector([...gds(errorCodes.ATT_SHUTDOWN), ...gds(errorCodes.ATT_SHUT_IDLE)]),
      'connection shutdown\n-Idle timeout expired.',
    );
  });

  test('formats server messages without a public error code', () => {
    const dynTableDoesNotExist = 336068914;

    expectFirebirdErrorMessage(
      statusVector([
        ...gds(errorCodes.NO_META_UPDATE),
        ...gds(errorCodes.DSQL_GRANT_FAILED),
        ...gds(dynTableDoesNotExist),
        ...stringArgument('NOPE'),
      ]),
      'unsuccessful metadata update\n-GRANT failed\n-Table NOPE does not exist',
    );
  });

  test('separates errors from warnings', () => {
    const buffer = statusVector([
      ...gds(errorCodes.RANDOM),
      ...stringArgument('error'),
      ...warning(errorCodes.SQLWARN),
      ...numberArgument(301),
    ]);

    let error: unknown;
    try {
      assertSuccessfulResponse(parseStatusVector(buffer), 'Firebird operation failed');
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(FbError);
    const fbError = error as FbError;
    expect(fbError.message).toBe('error');
    expect(fbError.errors).toEqual([errorCodes.RANDOM]);
    expect(fbError.warnings).toEqual([errorCodes.SQLWARN]);
    expect(fbError.status).toEqual([
      { type: 'error', code: errorCodes.RANDOM, args: ['error'] },
      { type: 'warning', code: errorCodes.SQLWARN, args: [301] },
    ]);
  });

  test('falls back to raw detail for unknown GDS codes', () => {
    expectFirebirdErrorMessage(
      statusVector([...gds(1), ...stringArgument('raw detail'), ...numberArgument(12)]),
      'Firebird operation failed: gds=1 | raw detail | 12',
    );
  });

  test('substitutes mixed string and number template arguments', () => {
    expectFirebirdErrorMessage(
      statusVector([...gds(errorCodes.IO_ERROR), ...cstringArgument('open'), ...numberArgument(7)]),
      'I/O error during "open" operation for file "7"',
    );
  });

  test('uses interpreted status text as a literal decoded message', () => {
    expectFirebirdErrorMessage(
      statusVector([...gds(errorCodes.DSQL_ERROR), ...interpretedArgument('already formatted')]),
      'Dynamic SQL Error\n-already formatted',
    );
  });
});
