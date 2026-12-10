# Inciro: limits and next steps

Status on 2026-12-09: the app is live at https://inciro.incept5.dev on 1 `t4g.micro` EC2 instance
(`eu-west-1`, tag `Name=inciro`). Sign-in emails come from `noreply@incept5.dev`, which has DKIM.

## 1. Hosting

**Done.** `deploy/setup.sh` made the AWS resources, and `deploy/deploy.sh` shipped the app.
Run `deploy/deploy.sh` for each new release. SSH access is open only to the IP that ran the setup.
If your IP changes, run `deploy/setup.sh` again to open SSH to the new IP.

**Still to check.** Make sure that the first sign-in emails arrive in the inbox, not in spam.

## 2. Backups

**Now.** `deploy/setup-backups.sh` sets up 3 layers. Run it again at any time; it changes nothing that is
already right and updates the scripts on the server.

1. **Every hour**, the server copies all boards (also deleted boards and the session secret) to a private
   S3 bucket in `eu-west-2` (London), away from the server in `eu-west-1`. New images go there too.
   Object Lock keeps each copy for at least 30 days: nobody, not the server either, can delete or change
   it in that time. Board copies stay 90 days. The server has no permission to delete anything there.
2. **Every day at 03:00 UTC**, AWS takes a snapshot of the whole server disk. It keeps 14.
3. **Every day at 04:30 UTC**, the server tests the newest copy: it downloads it into an empty folder,
   checks its fingerprint, starts a second Inciro on it, signs in and opens every board. Each board must
   load with the same objects as in the copy, and every image must be in the bucket. The result goes to
   `s3://<bucket>/reports/latest.json`. If any check fails, or the newest copy is more than 3 hours old,
   an email goes to the alert address.

**Restore.** `deploy/restore.sh` lists the copies. `deploy/restore.sh <copy> --board <id>` puts back one
board; `--all` puts back every board. The boards from before stay on the server in
`/var/lib/inciro/before-restore-<time>/`.

**Gap.** The tests run on the server. If the server is down, no test runs and no email comes. A check from
outside (for example a monitor on `/healthz`) would catch that.

## 3. Deleted boards stay on the disk

**Now.** "Delete" renames the board file to `<id>.json.deleted`. The board leaves the list, but the file stays.

**Next step.** Add a "Recently deleted" view to get a board back, and remove the old files after 30 days.

## 4. Two people who change the same object

**Now.** The server keeps the last change it gets for each object. If 2 people change the same sticky note
at the same moment, the change that arrives first is lost. Changes to different objects never conflict.

**Who it affects.** This is rare in workshops. It happens most when 2 people type in the same sticky note.

**Next step.** Show "Sasha is editing" on an object while a person types in it, and block other editors.
For full merges of text, change the sync to a CRDT library, for example Yjs.

## 5. Undo is local

**Now.** Undo reverts only your own changes. If a teammate changes an object after you, your undo puts
your old version back over their change.

**Next step.** Skip an undo step when someone else changed that object after you.

## 6. Missing whiteboard features

These Miro-style features are not there:

- rotate objects;
- group and ungroup (⌘G);
- comments and @mentions;
- rich text inside one text box (for example, 1 bold word);
- tables, mind maps, kanban cards and templates;
- export a board or a frame to PNG or PDF;
- version history for a board;
- a board-level "view only" mode, or boards that are private to 1 person.

**Next step.** Do rotation, grouping and PNG export first. They are the most common requests.

## 7. Access control is all or nothing

**Now.** Each person with an `@incept5.com` email can open, change and delete each board.
There are no owners and no roles.

**Next step.** Store an owner on each board, and let only the owner delete it. Add "view only" sharing if
people outside the team must see a board.

## 8. Sign-in

**Now.** The server sends a sign-in link that works 1 time for 20 minutes. A signed, HttpOnly cookie then
keeps the browser signed in for 400 days, and the server renews it each week of use.

**Limits.**

- AWS SES (the email service) is in "sandbox" mode. It can send only to verified domains, which is enough
  because `incept5.com` is verified. The limit is 200 emails each day.
- You cannot sign out on all devices at the same time. A change of the session secret signs out every person.
- The pending sign-in links are kept in memory. A server restart cancels them, and the user asks for a new link.

**Next step.** If the team prefers it, add "Sign in with Google" for the `incept5.com` Workspace.
That needs an OAuth client from the Google Cloud console.

## 9. Size and speed

**Now.** The server keeps each open board in memory. The browser draws each object as SVG. Boards with
a few thousand objects are fine. Very large boards (more than about 10,000 objects) become slow.

**Next step.** If boards get that big, draw with a canvas renderer and load boards in parts.

## 10. Tests

**Now.** There are no automatic tests in the repository. A browser test ran by hand during the build:
it placed each object type, checked the snap guides, and checked that the server saved each object.

**Next step.** Add Playwright tests for sign-in, create, connect, undo and sync between 2 browsers,
and run them in GitHub Actions on each pull request.
