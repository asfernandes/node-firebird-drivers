[![CI](https://github.com/asfernandes/node-firebird-drivers/workflows/CI/badge.svg)](https://github.com/asfernandes/node-firebird-drivers/actions?query=workflow%3ACI)
[![npm version](https://badge.fury.io/js/node-firebird-driver-native.svg)](https://www.npmjs.com/package/node-firebird-driver-native)

# Firebird high-level native client for Node.js / TypeScript

`node-firebird-driver-native` is a modern (Firebird 3+ client, Node.js 18+, TypeScript) native client for Firebird based in the
`node-firebird-driver` API.

## Installation

```sh
yarn add node-firebird-driver-native
```

## Usage example

```ts
import { createNativeClient, getDefaultLibraryFilename } from 'node-firebird-driver-native';

async function test() {
  const client = createNativeClient(getDefaultLibraryFilename());

  const attachment = await client.createDatabase('/tmp/new-db.fdb');
  const transaction = await attachment.startTransaction();

  await attachment.execute(transaction, 'create table t1 (n integer, d date)');
  await transaction.commitRetaining();

  const statement1 = await attachment.prepare(transaction, 'insert into t1 values (?, ?)');
  await statement1.execute(transaction, [1, new Date()]);
  await statement1.execute(transaction, [2, new Date()]);
  await statement1.execute(transaction, [3, new Date()]);
  await statement1.dispose();

  const resultSet = await attachment.executeQuery(transaction, 'select n, d from t1 where n <= ?', [2]);
  const rows = await resultSet.fetch();

  for (const columns of rows) console.log(`n: ${columns[0]}, d: ${columns[1]}`);

  await resultSet.close();

  await transaction.commit();
  await attachment.dropDatabase();

  await client.dispose();
}

test().then(() => console.log('Finish...'));
```

See more examples in [packages/node-firebird-driver/src/test](https://github.com/asfernandes/node-firebird-drivers/tree/master/packages/node-firebird-driver/src/test) directory.

## Error handling

Errors raised by Firebird are instances of `FbError`. Use its `errors` property and the `errorCodes` constants to
identify them, instead of parsing the message:

```ts
import { errorCodes, FbError } from 'node-firebird-driver-native';

try {
  await attachment.execute(transaction, 'insert into t1 values (1, current_date)');
} catch (e) {
  if (e instanceof FbError && e.errors.includes(errorCodes.UNIQUE_KEY_VIOLATION)) {
    console.log('Duplicate key');
  } else {
    throw e;
  }
}
```

The `status` property has all the error and warning codes together with their arguments.

# Donation

If this project help you reduce time to develop, you can show your appreciation with a donation.

- GitHub Sponsor: https://github.com/sponsors/asfernandes
- Pix (Brazil): 278dd4e5-8226-494d-93a9-f3fb8a027a99
- BTC: 1Q1W3tLD1xbk81kTeFqobiyrEXcKN1GfHG
- [![paypal](https://www.paypalobjects.com/en_US/i/btn/btn_donateCC_LG.gif)](https://www.paypal.com/cgi-bin/webscr?cmd=_s-xclick&hosted_button_id=X3JMTGW92LQEL)
