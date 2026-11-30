# Short-window query experiment (SG-30)

Rebuildable local experiments. They never touch production data. Run from the repo root.

    # 1. Build a synthetic database (N occurrences spread over DAYS days, with 2 database and 1 dependency row each)
    N=600000 DAYS=40 DB=/tmp/sgx/big.sqlite npx tsx scripts/experiments/seed.ts

    # 2. Event-loop blocking per step: services | indexes | cleanup | backup (backup also times verifyBackup)

    # 3. Short-window query cost on a recent, high-volume database (all rows inside the last hour)
    N=1000000 DAYS=0.0416 DB=/tmp/sgx/recent.sqlite npx tsx scripts/experiments/seed.ts
    npx tsx scripts/experiments/measure-windows.ts /tmp/sgx/recent.sqlite

