import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const fileArg = process.argv[2];
if (!fileArg) {
  console.error("Usage: npm run validate -- <path-to-run-log.json>");
  process.exit(1);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(__dirname, "../schema/run-log.v1.schema.json");
const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const data = JSON.parse(readFileSync(resolve(process.cwd(), fileArg), "utf8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema);

if (validate(data)) {
  console.log("valid");
  process.exit(0);
} else {
  console.error(JSON.stringify(validate.errors, null, 2));
  process.exit(1);
}
