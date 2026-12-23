import { generate, load } from 'node-cloop-gen';
import { generateErrorCodes } from './error-codes';
import { patch } from './patch';

const root = process.cwd();
const inputFile = `${root}/src/generate-files/firebird.cloop.json`;
const outputCppNapi = `${root}/src/native/cloop-gen.h`;
const outputTs = `${root}/src/lib/cloop-gen.ts`;
const errorCodesHeader = `${root}/src/native/include/firebird/impl/iberror_c.h`;
const outputErrorCodesTs = `${root}/../node-firebird-driver/src/lib/error-codes.ts`;

const library = load(inputFile);

patch(library);

generate({
  library,
  outputCppNapi,
  outputTs,
  namespace: 'fb',
});

generateErrorCodes(errorCodesHeader, outputErrorCodesTs);
