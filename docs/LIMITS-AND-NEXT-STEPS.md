# Inciro: limits and next steps

Status on 2026-12-09: the app is built and tested on a laptop. It is not hosted yet.

## 1. Hosting is not done

**Now.** The scripts `deploy/setup.sh` and `deploy/deploy.sh` exist, but nobody has run them.
`inciro.incept5.dev` does not resolve.

**Why.** The setup adds records to the shared `incept5.dev` DNS zone and starts a paid server
(1 `t4g.micro` instance in `eu-west-1`, about $7 each month). A person must approve that.

**Next step.** Run `deploy/setup.sh`, then `deploy/deploy.sh`. Then sign in with an `@incept5.com`
email on the live site, and make sure that the sign-in email arrives in the inbox, not in spam.

## 2. No backups

**Now.** Each board is 1 JSON file in `/var/lib/inciro/boards` on the server. Uploaded images are in
`/var/lib/inciro/uploads`. The disk stays if someone terminates the instance, but nothing copies the data
to a second place.

**Risk.** If the disk fails, or if someone deletes a board by mistake, the team loses that work. Nobody can
get it back.

**Next step.** Add a daily EBS snapshot with Amazon Data Lifecycle Manager, and keep 14 days.
Alternatively, copy `/var/lib/inciro` to a private S3 bucket each night.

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
