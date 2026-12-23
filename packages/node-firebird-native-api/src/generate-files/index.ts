import { generate, load } from 'node-cloop-gen';
import { generateErrorCodes } from './error-codes';
import { generateErrorMessages } from './error-messages';
import { patch } from './patch';

const root = process.cwd();
const inputFile = `${root}/src/generate-files/firebird.cloop.json`;
const outputCppNapi = `${root}/src/native/cloop-gen.h`;
const outputTs = `${root}/src/lib/cloop-gen.ts`;
const headersDirectory = `${root}/src/native/include/firebird/impl`;
const outputErrorCodesTs = `${root}/../node-firebird-driver/src/lib/error-codes.ts`;
const outputErrorMessagesTs = `${root}/../node-firebird-driver-wire/src/lib/error-messages.ts`;

const library = load(inputFile);

patch(library);

generate({
  library,
  outputCppNapi,
  outputTs,
  namespace: 'fb',
});

generateErrorCodes(`${headersDirectory}/iberror_c.h`, outputErrorCodesTs);

generateErrorMessages(headersDirectory, outputErrorMessagesTs).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
