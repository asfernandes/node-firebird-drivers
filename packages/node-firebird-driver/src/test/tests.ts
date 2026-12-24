import {
  Blob,
  BlobSeekWhence,
  Client,
  DatabaseReadWriteMode,
  errorCodes,
  FbError,
  StatementType,
  TransactionIsolation,
  ZonedDate,
  ZonedDateEx,
} from '../lib';

import * as fs from 'fs-extra-promise';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ensureDriverTestTmpDir, getDriverTestDatabaseUri, loadDriverTestConfig } from './test-config';

export function runCommonTests(client: Client) {
  async function getServerMajorVersion(attachment: any, transaction: any): Promise<number> {
    const [engineVersion] = await attachment.executeSingleton(
      transaction,
      "select rdb$get_context('SYSTEM', 'ENGINE_VERSION') from rdb$database",
    );

    return parseInt(String(engineVersion), 10);
  }

  function dateToString(d: Date) {
    return d && `${(d.getFullYear() + '').padStart(4, '0')}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function timeToString(d: Date) {
    return d && `${d.getHours()}:${d.getMinutes()}:${d.getSeconds()}.${d.getMilliseconds()}`;
  }

  function timeTzToString(zd: ZonedDateEx) {
    if (!zd) {
      return null;
    }

    const d = new Date(zd.date.getTime() + zd.offset * 60 * 1000);

    return `time '${d.getUTCHours()}:${d.getUTCMinutes()}:${d.getUTCSeconds()}.${d.getUTCMilliseconds()} ${zd.timeZone}'`;
  }

  function dateTimeToString(d: Date) {
    return d && `${dateToString(d)} ${timeToString(d)}`;
  }

  function dateTimeTzToString(zd: ZonedDateEx) {
    if (!zd) {
      return null;
    }

    const d = new Date(zd.date.getTime() + zd.offset * 60 * 1000);

    return (
      `timestamp '${(d.getUTCFullYear() + '').padStart(4, '0')}-${d.getUTCMonth() + 1}-${d.getUTCDate()} ` +
      `${d.getUTCHours()}:${d.getUTCMinutes()}:${d.getUTCSeconds()}.${d.getUTCMilliseconds()} ${zd.timeZone}'`
    );
  }

  describe('node-firebird-driver', () => {
    const testConfig = loadDriverTestConfig();
    let createdTmpDir = false;

    beforeAll(() => {
      expect(client.isValid).toBeTruthy();

      createdTmpDir = ensureDriverTestTmpDir(testConfig).createdTmpDir;

      const defaultOptions = {
        password: testConfig.password,
        username: testConfig.username,
      };

      client.defaultCreateDatabaseOptions = {
        forcedWrite: false,
        ...defaultOptions,
      };

      client.defaultConnectOptions = {
        ...defaultOptions,
      };
    });

    afterAll(async () => {
      await client.dispose();

      expect(client.isValid).toBeFalsy();

      if (createdTmpDir) {
        fs.rmdirSync(testConfig.tmpDir!);
      }
    });

    describe('Client', () => {
      test('#createDatabase()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Client-createDatabase.fdb'),
        );
        await attachment.dropDatabase();
      });

      test('#connect()', async () => {
        const filename = getDriverTestDatabaseUri(testConfig, 'Client-connect.fdb');
        const attachment1 = await client.createDatabase(filename);
        const attachment2 = await client.connect(filename);

        expect(attachment1.isValid).toBeTruthy();
        expect(attachment2.isValid).toBeTruthy();

        await attachment2.disconnect();
        await attachment1.dropDatabase();

        expect(attachment1.isValid).toBeFalsy();
        expect(attachment2.isValid).toBeFalsy();
      });

      test('setDatabaseReadWriteMode', async () => {
        const filename = getDriverTestDatabaseUri(testConfig, 'setDatabaseReadWriteMode.fdb');
        const attachment1 = await client.createDatabase(filename);
        await attachment1.disconnect();

        const attachment2 = await client.connect(filename, {
          setDatabaseReadWriteMode: DatabaseReadWriteMode.READ_ONLY,
        });
        try {
          const transaction = await attachment2.startTransaction();
          await expect(attachment2.execute(transaction, 'create table t1 (id integer)')).rejects.toThrow();
          await transaction.rollback();
        } finally {
          await attachment2.disconnect();
        }

        const attachment3 = await client.connect(filename, {
          setDatabaseReadWriteMode: DatabaseReadWriteMode.READ_WRITE,
        });
        try {
          const transaction = await attachment3.startTransaction();
          await attachment3.execute(transaction, 'create table t1 (id integer)');
          await transaction.commit();
        } finally {
          await attachment3.disconnect();
        }

        const attachment4 = await client.connect(filename);
        await attachment4.dropDatabase();
      });
    });

    describe('Attachment', () => {
      test('#startTransaction()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-startTransaction.fdb'),
        );

        const isolationQuery = "select rdb$get_context('SYSTEM', 'ISOLATION_LEVEL') from rdb$database";

        const transaction1 = await attachment.startTransaction();
        expect(transaction1.isValid).toBeTruthy();
        expect((await attachment.executeSingleton(transaction1, isolationQuery))[0]).toBe('SNAPSHOT');
        await transaction1.commit();
        expect(transaction1.isValid).toBeFalsy();

        const transaction2 = await attachment.startTransaction({
          isolation: TransactionIsolation.READ_COMMITTED,
        });
        expect(transaction2.isValid).toBeTruthy();
        expect((await attachment.executeSingleton(transaction2, isolationQuery))[0]).toBe('READ COMMITTED');
        await transaction2.commit();
        expect(transaction2.isValid).toBeFalsy();

        const transaction3 = await attachment.startTransaction({
          isolation: TransactionIsolation.CONSISTENCY,
        });
        expect(transaction3.isValid).toBeTruthy();
        expect((await attachment.executeSingleton(transaction3, isolationQuery))[0]).toBe('CONSISTENCY');
        await transaction3.commit();
        expect(transaction3.isValid).toBeFalsy();

        await attachment.dropDatabase();
      });

      test('#prepare()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'Attachment-prepare.fdb'));
        const transaction = await attachment.startTransaction();

        const statement = await attachment.prepare(transaction, 'create table t1 (n1 integer)');
        expect(statement.isValid).toBeTruthy();
        await statement.dispose();
        expect(statement.isValid).toBeFalsy();

        let error: Error | undefined;
        try {
          await attachment.prepare(transaction, 'create select t1 (n1 integer)');
        } catch (e) {
          error = e as Error;
          expect(error).toBeInstanceOf(FbError);
          const fbError = error as FbError;
          expect(fbError.errors).toContain(errorCodes.DSQL_ERROR);
          expect(fbError.status).toEqual([
            { type: 'error', code: errorCodes.DSQL_ERROR, args: [] },
            { type: 'error', code: errorCodes.SQLERR, args: [-104] },
            { type: 'error', code: errorCodes.DSQL_TOKEN_UNK_ERR, args: [1, 8] },
            { type: 'error', code: errorCodes.RANDOM, args: ['select'] },
          ]);
          expect(fbError.message).toBe(
            'Dynamic SQL Error\n' + '-SQL error code = -104\n' + '-Token unknown - line 1, column 8\n' + '-select',
          );
        }

        expect(error).toBeTruthy();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('statement.type', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'Statement-type.fdb'));
        const transaction = await attachment.startTransaction();

        const s1 = await attachment.prepare(transaction, 'select * from rdb$database');
        expect(await s1.type).toBe(StatementType.SELECT);
        await s1.dispose();

        const s2 = await attachment.prepare(
          transaction,
          "insert into rdb$types (rdb$type_name, rdb$type, rdb$field_name) values ('A', 1, 'B')",
        );
        expect(await s2.type).toBe(StatementType.INSERT);
        await s2.dispose();

        const s3 = await attachment.prepare(transaction, 'update rdb$database set rdb$description = null');
        expect(await s3.type).toBe(StatementType.UPDATE);
        await s3.dispose();

        const s4 = await attachment.prepare(transaction, 'delete from rdb$types where 1 = 0');
        expect(await s4.type).toBe(StatementType.DELETE);
        await s4.dispose();

        const s5 = await attachment.prepare(transaction, 'create table t_stmt_type (n integer)');
        expect(await s5.type).toBe(StatementType.DDL);
        await s5.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      //// TODO: #executeTransaction

      test('#execute()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'Attachment-execute.fdb'));
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        await attachment.execute(transaction, 'insert into t1 (n1) values (1)');

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeQuery()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeQuery.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const resultSet = await attachment.executeQuery(transaction, 'select n1 from t1');
        expect(resultSet.isValid).toBeTruthy();
        await resultSet.close();
        expect(resultSet.isValid).toBeFalsy();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeSingleton()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeSingleton.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const result = await attachment.executeSingleton(transaction, 'insert into t1 values (11) returning n1');
        expect(result.length).toBe(1);
        expect(result[0]).toBe(11);

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeSingletonAsObject()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeSingletonAsObject.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const output = await attachment.executeSingletonAsObject<{
          N1: number;
        }>(transaction, 'insert into t1 values (11) returning n1');
        expect(output.N1).toBe(11);

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeReturning()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeReturning.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const result = await attachment.executeReturning(transaction, 'insert into t1 values (11) returning n1');
        expect(result.length).toBe(1);
        expect(result[0]).toBe(11);

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeReturningAsObject()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeReturningAsObject.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const output = await attachment.executeReturningAsObject<{
          N1: number;
        }>(transaction, 'insert into t1 values (11) returning n1');
        expect(output.N1).toBe(11);

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#queueEvents()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-queueEvents.fdb'),
        );

        const eventNames: [string, number][] = [
          ['EVENT1', 16],
          ['EVENT2', 8],
        ];

        const eventsObj = eventNames.map(([name, expected]) => {
          let resolver: () => void = undefined!;

          const obj = {
            name,
            expected,
            count: 0,
            promise: new Promise<void>((resolve) => (resolver = resolve)),
          };

          return { ...obj, resolver };
        });
        const eventsMap = new Map(eventsObj.map((ev) => [ev.name, ev]));

        const eventHandler = async (counters: [string, number][]) => {
          counters.forEach(([name, count]) => {
            const obj = eventsMap.get(name)!;
            const newCount = obj.count + count;
            obj.count = newCount;

            if (newCount >= obj.expected) {
              obj.resolver();
            }
          });

          if (Array.from(eventsMap.values()).every((obj) => obj.count >= obj.expected)) {
            const eventsToCancel = events;
            if (eventsToCancel) {
              events = null!;
              await eventsToCancel.cancel();
              expect(eventsToCancel.isValid).toBeFalsy();
            }
          }
        };

        let events = await attachment.queueEvents(Array.from(eventsMap.keys()), eventHandler);

        const transaction = await attachment.startTransaction();
        try {
          // Iterate more times than the neccessary so that
          // eventHandler may have a chance to cancel the events.
          for (let i = 0; i < 20; ++i) {
            await attachment.execute(
              transaction,
              `
							execute block as
							begin
							    post_event 'EVENT1';
							    post_event 'EVENT1';
							    post_event 'EVENT2';
							    post_event 'EVENT3';
							end
						`,
            );

            // Commit retaining to test internal event rescheduling
            // after each handler dispatch.
            await transaction.commitRetaining();
            expect(transaction.isValid).toBeTruthy();
          }
        } finally {
          await transaction.commit();
          expect(transaction.isValid).toBeFalsy();
        }

        await Promise.all(eventsObj.map((ev) => ev.promise));

        if (events) {
          await events.cancel();
        }

        eventsObj.forEach((ev) => expect(ev.count).toBeGreaterThanOrEqual(ev.expected));

        await attachment.dropDatabase();
      });

      test('#cancelOperation()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-cancelOperation.fdb'),
        );
        const transaction1 = await attachment.startTransaction();

        await attachment.execute(transaction1, 'create table t1(n1 integer)');
        await transaction1.commitRetaining();

        await attachment.execute(transaction1, 'insert into t1 values (1)');
        await transaction1.commitRetaining();

        await attachment.execute(transaction1, 'update t1 set n1 = n1 + 1');

        await attachment.enableCancellation(true);

        const transaction2 = await attachment.startTransaction();

        const promise = attachment
          .execute(transaction2, 'update t1 set n1 = n1 - 1')
          .catch((e) => `Error: ${e.message}`);

        await new Promise((resolve) => setTimeout(resolve, 1000));

        await attachment.cancelOperation();

        await expect(promise).resolves.toEqual('Error: operation was cancelled');

        await transaction2.commit();
        await transaction1.commit();
        await attachment.dropDatabase();
      });
    });

    describe('Transaction', () => {
      test('#commit()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'Transaction-commit.fdb'));
        const transaction = await attachment.startTransaction();
        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#commitRetaining()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Transaction-commitRetaining.fdb'),
        );
        const transaction = await attachment.startTransaction();
        await transaction.commitRetaining();
        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#rollback()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Transaction-rollback.fdb'),
        );
        const transaction = await attachment.startTransaction();
        await transaction.rollback();
        await attachment.dropDatabase();
      });

      test('#rollbackRetaining()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Transaction-rollbackRetaining.fdb'),
        );
        const transaction = await attachment.startTransaction();
        await transaction.rollbackRetaining();
        await transaction.rollback();
        await attachment.dropDatabase();
      });

      test('transaction left opened', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Transaction-left-opened.fdb'),
        );
        await attachment.startTransaction();
        await attachment.dropDatabase();
      });
    });

    describe('Statement', () => {
      test('#execute()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'Statement-execute.fdb'));
        const transaction = await attachment.startTransaction();

        const statement1 = await attachment.prepare(transaction, 'create table t1 (n1 integer)');
        await statement1.execute(transaction);
        await statement1.dispose();
        await transaction.commitRetaining();

        const statement2 = await attachment.prepare(transaction, 'insert into t1 (n1) values (?)');
        await statement2.execute(transaction, [1]);
        await statement2.execute(transaction, [null]);
        await statement2.execute(transaction, [10]);
        await statement2.execute(transaction, [100]);
        expect(statement2.isValid).toBeTruthy();
        await statement2.dispose();
        expect(statement2.isValid).toBeFalsy();

        const rs = await attachment.executeQuery(
          transaction,
          `select sum(n1) || ', ' || count(n1) || ', ' || count(*) ret from t1`,
        );
        const ret = await rs.fetchAsObject<{ RET: string }>();
        await rs.close();

        expect(ret[0].RET).toStrictEqual('111, 3, 4');

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeQuery()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Statement-executeQuery.fdb'),
        );
        const transaction = await attachment.startTransaction();

        const statement1 = await attachment.prepare(transaction, 'create table t1 (n1 integer)');
        await statement1.execute(transaction);
        await statement1.dispose();
        await transaction.commitRetaining();

        const statement2 = await attachment.prepare(transaction, 'select n1 from t1');
        const resultSet2 = await statement2.executeQuery(transaction);
        await resultSet2.close();
        await statement2.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeSingleton()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeSingleton.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const statement = await attachment.prepare(transaction, 'insert into t1 values (11) returning n1, n1 * 2');

        const result = await statement.executeSingleton(transaction);
        expect(result.length).toBe(2);
        expect(result[0]).toBe(11);
        expect(result[1]).toBe(11 * 2);

        await statement.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#executeReturning()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Attachment-executeReturning.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        const statement = await attachment.prepare(transaction, 'insert into t1 values (11) returning n1, n1 * 2');

        const result = await statement.executeReturning(transaction);
        expect(result.length).toBe(2);
        expect(result[0]).toBe(11);
        expect(result[1]).toBe(11 * 2);

        await statement.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#columnLabels()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Statement-columnLabels.fdb'),
        );
        const transaction = await attachment.startTransaction();

        const statement1 = await attachment.prepare(transaction, 'create table t1 (n1 integer)');
        expect(await statement1.columnLabels).toStrictEqual([]);
        await statement1.execute(transaction);
        await statement1.dispose();
        await transaction.commitRetaining();

        const statement2 = await attachment.prepare(transaction, 'select n1, n1 x from t1');
        expect(await statement2.columnLabels).toStrictEqual(['N1', 'X']);
        await statement2.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#hasResultSet()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'Statement-hasResultSet.fdb'),
        );
        const transaction = await attachment.startTransaction();

        const statement1 = await attachment.prepare(transaction, 'create table t1 (n1 integer)');
        expect(statement1.hasResultSet).toBe(false);
        await statement1.execute(transaction);
        await statement1.dispose();

        await transaction.commitRetaining();

        const statement2 = await attachment.prepare(transaction, 'insert into t1 values (1)');
        expect(statement2.hasResultSet).toBe(false);
        await statement2.dispose();

        const serverMajorVersion = await getServerMajorVersion(attachment, transaction);
        const statement3 = await attachment.prepare(
          transaction,
          serverMajorVersion >= 4 ? 'insert into t1 values (1) returning *' : 'insert into t1 values (1) returning n1',
        );
        expect(statement3.hasResultSet).toBe(false);
        await statement3.dispose();

        const statement4 = await attachment.prepare(transaction, 'execute block as begin end');
        expect(statement4.hasResultSet).toBe(false);
        await statement4.dispose();

        const statement5 = await attachment.prepare(transaction, 'select * from t1');
        expect(statement5.hasResultSet).toBe(true);
        await statement5.dispose();

        const statement6 = await attachment.prepare(
          transaction,
          'execute block returns (n integer) as begin suspend; end',
        );
        expect(statement6.hasResultSet).toBe(true);
        await statement6.dispose();

        const statement7 = await attachment.prepare(transaction, 'execute block returns (n integer) as begin end');
        expect(statement7.hasResultSet).toBe(true);
        await statement7.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });
    });

    describe('ResultSet', () => {
      test('reads and writes timestamp with time zone values with numeric offsets', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'ResultSet-timestamp-time-zone-offset.fdb'),
        );
        const transaction = await attachment.startTransaction();

        try {
          const serverMajorVersion = await getServerMajorVersion(attachment, transaction);

          if (serverMajorVersion < 4) {
            return;
          }

          const resultSet = await attachment.executeQuery(
            transaction,
            `select
              timestamp '2021-06-07 11:56:32.123 -03:00',
              timestamp '2021-06-07 11:56:32.123 +05:30'
            from rdb$database`,
          );

          try {
            const [columns] = await resultSet.fetch();
            expect(columns).toHaveLength(2);
            const negativeOffset = columns[0] as ZonedDateEx;
            const positiveOffset = columns[1] as ZonedDateEx;

            expect(negativeOffset.date.toISOString()).toBe('2021-06-07T14:56:32.123Z');
            expect(negativeOffset.timeZone).toBe('-03:00');
            expect(negativeOffset.offset).toBe(-180);
            expect(positiveOffset.date.toISOString()).toBe('2021-06-07T06:26:32.123Z');
            expect(positiveOffset.timeZone).toBe('+05:30');
            expect(positiveOffset.offset).toBe(330);
          } finally {
            await resultSet.close();
          }

          const [writtenOffset] = await attachment.executeSingleton(
            transaction,
            'select cast(? as timestamp with time zone) from rdb$database',
            [
              {
                date: new Date(Date.UTC(2021, 6 - 1, 7, 14, 56, 32, 123)),
                timeZone: '-03:00',
              } as ZonedDate,
            ],
          );
          expect(writtenOffset.date.toISOString()).toBe('2021-06-07T14:56:32.123Z');
          expect(writtenOffset.timeZone).toBe('-03:00');
          expect(writtenOffset.offset).toBe(-180);
        } finally {
          await transaction.rollback();
          await attachment.dropDatabase();
        }
      });

      test('#fetch()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'ResultSet-fetch.fdb'));

        let transaction = await attachment.startTransaction();
        const serverMajorVersion = await getServerMajorVersion(attachment, transaction);

        const blobBuffer = Buffer.alloc(11, '12345678á9');

        const fields = [
          { name: 'x_short', type: 'numeric(2)', valToStr: (v: any) => v },
          { name: 'x_int', type: 'integer', valToStr: (v: any) => v },
          {
            name: 'x_int_scale',
            type: 'numeric(5, 2)',
            valToStr: (v: any) => v,
          },
          { name: 'x_bigint', type: 'bigint', valToStr: (v: any) => v },
          {
            name: 'x_bigint_scale',
            type: 'numeric(15, 2)',
            valToStr: (v: any) => v,
          },
          ...(serverMajorVersion >= 4
            ? ([
                { name: 'x_int128', type: 'int128', valToStr: (v: any) => v },
                {
                  name: 'x_int128_scale',
                  type: 'numeric(20, 2)',
                  valToStr: (v: any) => v,
                },
                { name: 'x_dec16', type: 'decfloat(16)', valToStr: (v: any) => v },
                { name: 'x_dec34', type: 'decfloat(34)', valToStr: (v: any) => v },
              ] as { name: string; type: string; valToStr: (v: any) => any }[])
            : []),
          {
            name: 'x_double',
            type: 'double precision',
            valToStr: (v: any) => v,
          },
          {
            name: 'x_date1',
            type: 'date',
            valToStr: (v: any) => `date '${dateToString(v)}'`,
          },
          {
            name: 'x_date2',
            type: 'date',
            valToStr: (v: any) => `date '${dateToString(v)}'`,
          },
          {
            name: 'x_date3',
            type: 'date',
            valToStr: (v: any) => `date '${dateToString(v)}'`,
          },
          {
            name: 'x_time',
            type: 'time',
            valToStr: (v: any) => `time '${timeToString(v)}'`,
          },
          ...(serverMajorVersion >= 4
            ? ([
                {
                  name: 'x_time_tz1',
                  type: 'time with time zone',
                  valToStr: (v: ZonedDate) =>
                    `${timeTzToString({ date: v.date, timeZone: 'GMT', offset: 0 })} at time zone '${v.timeZone}'`,
                },
                {
                  name: 'x_time_tz2',
                  type: 'time with time zone',
                  valToStr: (v: ZonedDate) =>
                    `${timeTzToString({ date: v.date, timeZone: 'GMT', offset: 0 })} at time zone '${v.timeZone}'`,
                },
              ] as { name: string; type: string; valToStr: (v: any) => any }[])
            : []),
          {
            name: 'x_timestamp1',
            type: 'timestamp',
            valToStr: (v: any) => `timestamp '${dateTimeToString(v)}'`,
          },
          {
            name: 'x_timestamp2',
            type: 'timestamp',
            valToStr: (v: any) => `timestamp '${dateTimeToString(v)}'`,
          },
          {
            name: 'x_timestamp3',
            type: 'timestamp',
            valToStr: (v: any) => `timestamp '${dateTimeToString(v)}'`,
          },
          ...(serverMajorVersion >= 4
            ? ([
                {
                  name: 'x_timestamp_tz1',
                  type: 'timestamp with time zone',
                  valToStr: (v: ZonedDate) =>
                    `${dateTimeTzToString({ date: v.date, timeZone: 'GMT', offset: 0 })} at time zone '${v.timeZone}'`,
                },
                {
                  name: 'x_timestamp_tz2',
                  type: 'timestamp with time zone',
                  valToStr: (v: ZonedDate) =>
                    `${dateTimeTzToString({ date: v.date, timeZone: 'GMT', offset: 0 })} at time zone '${v.timeZone}'`,
                },
              ] as { name: string; type: string; valToStr: (v: any) => any }[])
            : []),
          { name: 'x_boolean', type: 'boolean', valToStr: (v: any) => v },
          {
            name: 'x_varchar',
            type: 'varchar(10) character set utf8',
            valToStr: (v: any) => `'${v}'`,
          },
          {
            name: 'x_char',
            type: 'char(10) character set utf8',
            valToStr: (v: any) => `'${v}'`,
          },
          {
            name: 'x_blob1',
            type: 'blob',
            valToStr: (v: Buffer) => `'${v.toString()}'`,
          },
          {
            name: 'x_blob2',
            type: 'blob',
            valToStr: () => `'${blobBuffer.toString()}'`,
          },
        ];

        const statement1 = await attachment.prepare(
          transaction,
          `create table t1 (${fields.map((f) => `${f.name} ${f.type}`).join(', ')})`,
        );
        await statement1.execute(transaction);
        await statement1.dispose();
        await transaction.commitRetaining();

        const recordCount = 5;
        let parameters: any[];

        {
          // scope
          const statement2a = await attachment.prepare(
            transaction,
            `insert into t1 (${fields.map((f) => f.name).join(', ')}) values (${fields.map(() => '?').join(', ')})`,
          );

          // Test execution in a new transaction, after the one used in prepare was committed.
          await transaction.commit();
          transaction = await attachment.startTransaction();

          const blob = await attachment.createBlob(transaction);
          expect(blob.isValid).toBeTruthy();
          await blob.write(blobBuffer);
          expect(blob.isValid).toBeTruthy();
          await blob.close();
          expect(blob.isValid).toBeFalsy();

          parameters = [
            -1,
            -2,
            -3.45,
            -2,
            -3.45,
            ...(serverMajorVersion >= 4
              ? [
                  '-45699999999999999999999999999999999876',
                  '-45699999999999999999999999999999999.87',
                  '-456999999999876',
                  '-456999999999999999999999999999.87',
                ]
              : []),
            -4.567,
            new Date(2017, 3 - 1, 26),
            new Date(new Date(2000, 3 - 1, 26).setFullYear(50)),
            new Date(9999, 3 - 1, 26),
            new Date(2020, 1 - 1, 1, 11, 56, 32, 123),
            ...(serverMajorVersion >= 4
              ? [
                  {
                    date: new Date(Date.UTC(2020, 1 - 1, 1, 11, 56, 32, 123)),
                    timeZone: 'America/New_York',
                  } as ZonedDate,
                  {
                    date: new Date(Date.UTC(2020, 1 - 1, 1, 11, 56, 32, 123)),
                    timeZone: 'America/Sao_Paulo',
                  } as ZonedDate,
                ]
              : []),
            new Date(2017, 3 - 1, 26, 11, 56, 32, 123),
            new Date(new Date(2000, 3 - 1, 26, 11, 56, 32, 123).setFullYear(50)),
            new Date(9999, 3 - 1, 26, 11, 56, 32, 123),
            ...(serverMajorVersion >= 4
              ? [
                  {
                    date: new Date(Date.UTC(2021, 6 - 1, 7, 11, 56, 32, 123)),
                    timeZone: 'America/New_York',
                  } as ZonedDate,
                  {
                    date: new Date(Date.UTC(2021, 6 - 1, 7, 11, 56, 32, 123)),
                    timeZone: 'America/Sao_Paulo',
                  } as ZonedDate,
                ]
              : []),
            true,
            '123áé4567',
            '123áé4567',
            blobBuffer,
            blob,
          ];

          for (let i = 0; i < recordCount; ++i) {
            await statement2a.execute(transaction, parameters);
          }
          await statement2a.dispose();
        }

        {
          // scope
          const statement2b = await attachment.prepare(
            transaction,
            `insert into t1 (${fields.map((f) => f.name).join(', ')}) ` +
              `values (${parameters.map((val, index) => fields[index].valToStr(val)).join(', ')})`,
          );

          for (let i = 0; i < recordCount; ++i) {
            await statement2b.execute(transaction);
          }
          await statement2b.dispose();
        }

        await transaction.commitRetaining();

        const statement3 = await attachment.prepare(
          transaction,
          `select ${[
            'x_short',
            'x_int',
            'x_int_scale',
            'x_bigint',
            'x_bigint_scale',
            ...(serverMajorVersion >= 4 ? ['x_int128', 'x_int128_scale', 'x_dec16', 'x_dec34'] : []),
            'x_double',
            'x_date1',
            'x_date2',
            'x_date3',
            'x_time',
            ...(serverMajorVersion >= 4 ? ['x_time_tz1', 'x_time_tz2'] : []),
            'x_timestamp1',
            'x_timestamp2',
            'x_timestamp3',
            ...(serverMajorVersion >= 4 ? ['x_timestamp_tz1', 'x_timestamp_tz2'] : []),
            'x_boolean',
            'x_varchar',
            'char_length(x_varchar)',
            'octet_length(x_varchar)',
            'x_char',
            'char_length(x_char)',
            'octet_length(x_char)',
            'null',
            'x_char || null',
            'x_blob1',
            'x_blob2',
          ].join(',\n\t\t\t\t\t\t\t')}\n\t\t\t\t\tfrom t1`,
        );
        const resultSet3 = await statement3.executeQuery(transaction);

        const data = await resultSet3.fetch();
        expect(data.length).toBe(recordCount * 2);

        for (const columns of data) {
          let n = 0;
          expect(columns[n++]).toBe(-1);
          expect(columns[n++]).toBe(-2);
          expect(columns[n++]).toBe(-3.45);
          expect(columns[n++]).toBe(-2);
          expect(columns[n++]).toBe(-3.45);
          if (serverMajorVersion >= 4) {
            expect(columns[n++]).toBe('-45699999999999999999999999999999999876');
            expect(columns[n++]).toBe('-45699999999999999999999999999999999.87');
            expect(columns[n++]).toBe('-456999999999876');
            expect(columns[n++]).toBe('-456999999999999999999999999999.87');
          }
          expect(columns[n++]).toBe(-4.567);
          expect(dateTimeToString(columns[n++])).toBe('2017-3-26 0:0:0.0');
          expect(dateTimeToString(columns[n++])).toBe('0050-3-26 0:0:0.0');
          expect(dateTimeToString(columns[n++])).toBe('9999-3-26 0:0:0.0');
          expect(timeToString(columns[n++])).toBe('11:56:32.123');
          if (serverMajorVersion >= 4) {
            expect(timeTzToString(columns[n++])).toBe(`time '6:56:32.123 America/New_York'`);
            expect(timeTzToString(columns[n++])).toBe(`time '8:56:32.123 America/Sao_Paulo'`);
          }
          expect(dateTimeToString(columns[n++])).toBe('2017-3-26 11:56:32.123');
          expect(dateTimeToString(columns[n++])).toBe('0050-3-26 11:56:32.123');
          expect(dateTimeToString(columns[n++])).toBe('9999-3-26 11:56:32.123');
          if (serverMajorVersion >= 4) {
            expect(dateTimeTzToString(columns[n++])).toBe(`timestamp '2021-6-7 7:56:32.123 America/New_York'`);
            expect(dateTimeTzToString(columns[n++])).toBe(`timestamp '2021-6-7 8:56:32.123 America/Sao_Paulo'`);
          }
          expect(columns[n++]).toBe(true);
          expect(columns[n++]).toBe('123áé4567');
          expect(columns[n++]).toBe(9);
          expect(columns[n++]).toBe(11);
          expect(columns[n++]).toBe('123áé4567 ');
          expect(columns[n++]).toBe(10);
          expect(columns[n++]).toBe(12);
          expect(columns[n++]).toBeNull();
          expect(columns[n++]).toBeNull();

          for (const i = n + 2; n < i; ++n) {
            const blob = columns[n] as Blob;
            expect(blob.isValid).toBeTruthy();
            const blobStream = await attachment.openBlob(transaction, blob);
            const buffer = Buffer.alloc(await blobStream.length);
            expect(await blobStream.read(buffer)).toBe(buffer.length);
            expect(await blobStream.read(buffer)).toBe(-1);

            await blobStream.close();

            expect(buffer.toString()).toBe('12345678á9');
          }

          expect(columns.length).toBe(n);
        }

        expect((await resultSet3.fetch()).length).toBe(0);
        expect((await resultSet3.fetch()).length).toBe(0);

        await resultSet3.close();
        await statement3.dispose();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#fetchAsObject()', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'ResultSet-fetchAsObject.fdb'),
        );
        const transaction = await attachment.startTransaction();
        const resultSet = await attachment.executeQuery(transaction, 'select 1 as a, 2 as b from rdb$database');
        const output = await resultSet.fetchAsObject<{
          A: number;
          B: number;
        }>();
        expect(output[0].A).toBe(1);
        expect(output[0].B).toBe(2);
        await resultSet.close();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('NONE charset uses charSetForNONE for read/write', async () => {
        const filename = getDriverTestDatabaseUri(testConfig, 'ResultSet-none-charset.fdb');

        {
          const attachment = await client.createDatabase(filename);
          const transaction = await attachment.startTransaction();
          await attachment.execute(transaction, 'create table t1 (id integer, x varchar(10) character set none)');
          await transaction.commitRetaining();
          await attachment.execute(
            transaction,
            "insert into t1 (id, x) values (1, cast(x'B99C9F' as varchar(3) character set none))",
          );
          await attachment.execute(
            transaction,
            "insert into t1 (id, x) values (2, cast(x'B1B6BC' as varchar(3) character set none))",
          );
          await transaction.commit();
          await attachment.disconnect();
        }

        {
          const attachment = await client.connect(filename);
          const transaction = await attachment.startTransaction();
          const row1 = await attachment.executeSingleton(transaction, 'select x from t1 where id = 1');
          const row2 = await attachment.executeSingleton(transaction, 'select x from t1 where id = 2');
          expect(row1[0]).toBe(Buffer.from('b99c9f', 'hex').toString('utf8'));
          expect(row2[0]).toBe(Buffer.from('b1b6bc', 'hex').toString('utf8'));
          await transaction.commit();
          await attachment.disconnect();
        }

        {
          const attachment = await client.connect(filename, { charSetForNONE: 'windows-1250' });
          const transaction = await attachment.startTransaction();
          const row = await attachment.executeSingleton(transaction, 'select x from t1 where id = 1');
          expect(row[0]).toBe('ąśź');
          await attachment.execute(transaction, 'insert into t1 (id, x) values (?, ?)', [101, 'ąśź']);
          const check = await attachment.executeSingleton(
            transaction,
            "select count(*) from t1 where id = 101 and x = cast(x'B99C9F' as varchar(3) character set none)",
          );
          expect(check[0]).toBe(1);
          await transaction.commit();
          await attachment.disconnect();
        }

        {
          const attachment = await client.connect(filename, { charSetForNONE: 'iso-8859-2' });
          const transaction = await attachment.startTransaction();
          const row = await attachment.executeSingleton(transaction, 'select x from t1 where id = 2');
          expect(row[0]).toBe('ąśź');
          await attachment.execute(transaction, 'insert into t1 (id, x) values (?, ?)', [201, 'ąśź']);
          const check = await attachment.executeSingleton(
            transaction,
            "select count(*) from t1 where id = 201 and x = cast(x'B1B6BC' as varchar(3) character set none)",
          );
          expect(check[0]).toBe(1);
          await transaction.commit();
          await attachment.dropDatabase();
        }
      });

      test('int64AsBigInt reads and writes BIGINT as exact bigint', async () => {
        const filename = getDriverTestDatabaseUri(testConfig, 'ResultSet-int64-as-bigint.fdb');
        const big = 9007199254740993n; // 2^53 + 1: not representable as a double

        {
          const attachment = await client.createDatabase(filename);
          const transaction = await attachment.startTransaction();
          await attachment.execute(
            transaction,
            'create table t1 (id integer, b bigint, n numeric(18, 2), i integer, d decimal(18, 0))',
          );
          await transaction.commitRetaining();
          await attachment.execute(transaction, `insert into t1 values (1, ${big}, 1.25, 7, ${big})`);
          await transaction.commit();

          // Default: unchanged, every integer is a number.
          const tx2 = await attachment.startTransaction();
          const row = await attachment.executeSingleton(tx2, 'select b, n, i from t1 where id = 1');
          expect(typeof row[0]).toBe('number');
          expect(row[1]).toBe(1.25);
          expect(row[2]).toBe(7);
          await tx2.commit();
          await attachment.disconnect();
        }

        {
          const attachment = await client.connect(filename, { int64AsBigInt: true });
          const transaction = await attachment.startTransaction();

          const row = await attachment.executeSingleton(transaction, 'select b, n, i, d from t1 where id = 1');
          // BIGINT and NUMERIC/DECIMAL(18, 0) are exact; scaled NUMERIC and INTEGER stay numbers.
          expect(row).toEqual([big, 1.25, 7, big]);

          await attachment.execute(transaction, 'insert into t1 (id, b) values (?, ?)', [2, -big]);
          await attachment.execute(transaction, 'insert into t1 (id, b) values (?, ?)', [3, 42]);
          await attachment.execute(transaction, 'insert into t1 (id, b) values (?, ?)', [4, '-9223372036854775808']);
          const rows = await attachment.executeQuery(transaction, 'select b from t1 where id > 1 order by id');
          expect(await rows.fetch()).toEqual([[-big], [42n], [-(2n ** 63n)]]);
          await rows.close();

          const count = await attachment.executeSingleton(transaction, 'select count(*) from t1 where b = ?', [big]);
          // count(*) is a BIGINT too
          expect(count[0]).toBe(1n);

          await transaction.commit();
          await attachment.dropDatabase();
        }
      });

      test('OCTETS charset preserves raw bytes for read/write', async () => {
        const filename = getDriverTestDatabaseUri(testConfig, 'ResultSet-octets-charset.fdb');

        const attachment = await client.createDatabase(filename);
        const transaction = await attachment.startTransaction();
        await attachment.execute(transaction, 'create table t1 (id integer, x varchar(4) character set octets)');
        await transaction.commitRetaining();

        await attachment.execute(
          transaction,
          "insert into t1 (id, x) values (1, cast(x'000102ff' as varchar(4) character set octets))",
        );

        const bytes = Buffer.from([0x00, 0x7f, 0x80, 0xff]);
        await attachment.execute(transaction, 'insert into t1 (id, x) values (2, ?)', [bytes]);

        const row1 = await attachment.executeSingleton(transaction, 'select x from t1 where id = 1');
        const row2 = await attachment.executeSingleton(transaction, 'select x from t1 where id = 2');

        expect(Buffer.isBuffer(row1[0])).toBeTruthy();
        expect(row1[0]).toEqual(Buffer.from([0x00, 0x01, 0x02, 0xff]));

        expect(Buffer.isBuffer(row2[0])).toBeTruthy();
        expect(row2[0]).toEqual(bytes);

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#fetch() with fetchSize', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'ResultSet-fetch-with-fetchSize.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (n1 integer)');
        await transaction.commitRetaining();

        await attachment.execute(
          transaction,
          `
					execute block
					as
						declare n integer = 0;
					begin
						while (n < 50) do
						begin
							insert into t1 values (:n);
							n = n + 1;
						end
					end
				`,
        );

        const rs = await attachment.executeQuery(transaction, 'select n1 from t1 order by n1');
        rs.defaultFetchOptions = { fetchSize: 5 };

        expect((await rs.fetch()).length).toBe(5);
        expect((await rs.fetch({ fetchSize: 2 })).length).toBe(2);
        expect((await rs.fetch()).length).toBe(5);
        expect((await rs.fetch({ fetchSize: 36 })).length).toBe(36);
        expect((await rs.fetch()).length).toBe(2);
        expect((await rs.fetch()).length).toBe(0);

        await rs.close();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#fetch() with fetchSize and exception', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'ResultSet-fetch-with-fetchSize.fdb'),
        );
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, "create exception e1 'e1'");
        await transaction.commitRetaining();

        const rs = await attachment.executeQuery(
          transaction,
          `
					execute block returns (n integer)
					as
					begin
						n = 1;
						suspend;
						n = 2;
						suspend;
						exception e1;
						n = 3;
						suspend;
					end
				`,
        );
        rs.defaultFetchOptions = { fetchSize: 5 };

        expect((await rs.fetch()).length).toBe(2);
        await expect(rs.fetch()).rejects.toBeTruthy();

        await rs.close();

        await transaction.commit();
        await attachment.dropDatabase();
      });

      test('#fetch() with large blob', async () => {
        const attachment = await client.createDatabase(
          getDriverTestDatabaseUri(testConfig, 'ResultSet-fetch-with-large-blob.fdb'),
        );
        let transaction = await attachment.startTransaction();
        await attachment.execute(transaction, `create table t1 (x_blob blob)`);

        await transaction.commit();
        transaction = await attachment.startTransaction();
        const buffer = Buffer.from('123'.repeat(60000));

        await attachment.execute(transaction, `insert into t1 (x_blob) values (?)`, [buffer]);

        await transaction.commit();
        transaction = await attachment.startTransaction();

        const resultSet = await attachment.executeQuery(transaction, `select x_blob from t1`);
        const result = await resultSet.fetch();
        const readStream = await attachment.openBlob(transaction, result[0][0]);

        const blobLength = await readStream.length;
        const resultBuffer = Buffer.alloc(blobLength);

        let size = 0;
        let n: number;
        while (size < blobLength && (n = await readStream.read(resultBuffer.slice(size))) > 0) {
          size += n;
        }

        await readStream.close();
        expect(resultBuffer.toString().length).toEqual(buffer.toString().length);
        expect(resultBuffer.toString()).toEqual(buffer.toString());

        await resultSet.close();
        await transaction.commit();
        await attachment.dropDatabase();
      });
    });

    describe('BlobStream', () => {
      test('#seek()', async () => {
        const attachment = await client.createDatabase(getDriverTestDatabaseUri(testConfig, 'BlobStream-seek.fdb'));
        const transaction = await attachment.startTransaction();

        await attachment.execute(transaction, 'create table t1 (id integer, b blob)');
        await transaction.commitRetaining();

        const blobStream = await attachment.createBlob(transaction, {
          type: 'STREAM',
        });
        await blobStream.write(Buffer.alloc(10, '1234567890'));
        await blobStream.close();
        await attachment.execute(transaction, 'insert into t1 (id, b) values (?, ?)', [1, blobStream.blob]);

        const blob = (await attachment.executeSingleton(transaction, 'select b from t1 where id = 1'))[0] as Blob;
        const readBlobStream = await attachment.openBlob(transaction, blob);

        const buffer = Buffer.alloc(3);

        expect(await readBlobStream.seek(2)).toBe(2);
        expect(await readBlobStream.read(buffer)).toBe(3);
        expect(buffer.toString()).toBe('345');

        expect(await readBlobStream.seek(-1, BlobSeekWhence.CURRENT)).toBe(4);
        expect(await readBlobStream.read(buffer)).toBe(3);
        expect(buffer.toString()).toBe('567');

        expect(await readBlobStream.seek(1, BlobSeekWhence.START)).toBe(1);
        expect(await readBlobStream.read(buffer)).toBe(3);
        expect(buffer.toString()).toBe('234');

        expect(await readBlobStream.seek(-2, BlobSeekWhence.END)).toBe(8);
        expect(await readBlobStream.read(buffer)).toBe(2);
        expect(buffer.slice(0, 2).toString()).toBe('90');

        await transaction.commit();
        await attachment.dropDatabase();
      });
    });
  });
}
