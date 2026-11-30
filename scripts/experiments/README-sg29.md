# Event-loop blocking experiment (SG-29)

Rebuildable local experiment. It never touches production data. Run from the repo root.

    N=600000 DAYS=40 DB=/tmp/sgx/big.sqlite npx tsx scripts/experiments/seed.ts
    npx tsx scripts/experiments/measure-blocking.ts <services|indexes|cleanup|backup> /tmp/sgx/big.sqlite

Each run copies the database first. `backup` times backup() and then the synchronous verifyBackup(); the maximum
event-loop gap is measured with a 10 ms timer. Result on 670 MB / 600k occurrences: cleanup 110 ms, services 200 ms,
indexes 270 ms, backup() 1 ms, verifyBackup() 2,791 ms. PR #20 moves scheduled verification to a worker thread.
