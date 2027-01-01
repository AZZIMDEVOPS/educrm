import "../src/db/load-env";
import { syncApplicationOwnersToFamily } from "../src/server/services/owner-sync-service";

async function main() {
  const res = await syncApplicationOwnersToFamily();
  console.log(
    JSON.stringify({
      ok: true,
      applicationsUpdated: res.applicationsUpdated,
      openTasksUpdated: res.openTasksUpdated,
    })
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
