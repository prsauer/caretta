import { run } from "./watch";

console.log(process.argv);
run(process.argv.slice(2)).catch((e) => {
  console.error(e);
  process.exit(1);
});
