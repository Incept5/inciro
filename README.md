# Inciro

A whiteboard for the Incept5 team: infinite canvas, sticky notes, shapes, text, connectors for flow charts,
frames, pen, images, A4 documents with headings and lists, snap guides, align and distribute, live cursors, light and dark theme.

Only `@incept5.com` emails can sign in. The server emails a one-time sign-in link; after that a signed,
HttpOnly cookie keeps the browser signed in (400 days, renewed each week of use).

## Run on a laptop

    npm install
    npm run build
    PORT=8787 DATA_DIR=./.data PUBLIC_URL=http://localhost:8787 npm start

With no `SES_REGION` set, the server prints the sign-in link in its log instead of sending email.
For live reload, run `npm run dev:server` and `npm run dev` (Vite on :5173), with PUBLIC_URL=http://localhost:5173.

## Host

    deploy/setup.sh    # once: SES sender, IAM role, EC2 t4g.micro, Elastic IP, DNS for inciro.incept5.dev
    deploy/deploy.sh   # every release: build, rsync, restart
    ALERT_EMAIL=you@incept5.com deploy/setup-backups.sh   # once: hourly backups to S3, daily restore test
    deploy/restore.sh  # list backups; restore one board or all

Data lives on the instance in `/var/lib/inciro` (one JSON file per board, plus uploaded images).

Limits and next steps: [docs/LIMITS-AND-NEXT-STEPS.md](docs/LIMITS-AND-NEXT-STEPS.md)
