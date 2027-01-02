# Install Yana Server manually with Docker Compose

Use this guide for a fresh installation where you manage `.env` yourself. The server archive includes a
Compose file that pins the released Yana images. You can start the server without building from source
or running the guided installer. Finish setup in your browser.

**Prefer guided setup?** The command in each server release runs its `install.sh` download helper.
It checks the archive's SHA-256 checksum, extracts `yana/` and runs `yana/install.sh`. Run the latter
from inside `yana/` to resume. Use an interactive terminal on a trusted network.

On Ubuntu and Debian, if Docker is missing, the installer asks before adding Docker's official APT
repository and key and installing Docker Engine, containerd, Buildx, Compose, curl and CA certificates.
Decline to leave the system unchanged. If your account cannot use Docker, the installer asks before adding it
to the `docker` group, which grants root-level access. It then goes on by itself. In other terminals the access
counts after you sign out and back in. The messages of Docker are in `yana/install.log`.
Removing Yana leaves Docker installed. If no other applications use Docker, follow Docker's
[Ubuntu](https://docs.docker.com/engine/install/ubuntu/#uninstall-docker-engine) or
[Debian](https://docs.docker.com/engine/install/debian/#uninstall-docker-engine) removal instructions.

## Guided setup on a rented cloud server

A cloud server is open to the internet, and the first address has no encryption. Keep Yana's ports closed and
open the setup through SSH instead.

1. In your cloud provider's firewall, block incoming TCP ports `3000` and `3443`. Keep SSH open. Don't rely on
   `ufw` or `firewalld` on the server: [ports that Docker publishes bypass them](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw).
2. Run the install command on the server. At **Use these settings?**, answer `n`. Keep port `3000` and enter
   `http://localhost:3000` for **Address people open in a browser**. If the installer suggests another port because
   `3000` is taken, use that port in every step here.
3. On your own computer, run this command with your server's sign-in details, and leave it running:

   ```sh
   ssh -L 3000:localhost:3000 you@your-server
   ```

4. Open the setup link from the installer in a browser on your own computer.

To use Yana without this connection, turn on remote access through Yana Cloud during setup or later in Settings.
To use your own domain, put an HTTPS reverse proxy in front of the web port. Then run `./install.sh` again in the
`yana` folder and enter the proxy's address as the browser address.

## 1. Prepare the host

Use a machine with a local Docker daemon running Linux containers, the Docker Compose plugin, Bash,
tar, OpenSSL and curl. Check that your account can run both commands:

```sh
docker info
docker compose version
```

Allow downloads from GitHub, GitHub Container Registry and Docker Hub. Check that the release includes
images for your CPU architecture. Leave room for the images, database, uploaded files and backups.
Optional assistant computers need about 3 GB more for their image, plus storage and memory for each computer.

**Secure the network before starting.** Compose publishes TCP ports `3000` and `3443` on all host
interfaces by default. Restrict both to trusted clients and check the rules from outside the trusted
network. Keep PostgreSQL and the Docker socket private. HTTP carries the setup token and passwords in
clear text. Use a trusted network for local HTTP, or put an HTTPS reverse proxy in front of the web
port and block untrusted direct access.

## 2. Unpack the server release

From [Yana releases](https://github.com/mrahmadt/yana/releases), choose a `server-vX.Y.Z` release and
download its `yana-server-X.Y.Z.tar.gz` asset. Skip the desktop packages and GitHub source archives.
Check the archive against the release's SHA-256 digest before extracting it.

In a private, writable directory with **no existing `yana` folder**, replace `X.Y.Z` with the version
you downloaded. Run the remaining commands from the extracted `yana` directory.

```sh
umask 077
tar -xzf yana-server-X.Y.Z.tar.gz
cd yana
```

Keep this directory, including `scripts/`, for maintenance. The default Compose project is `yana`.
If that project already exists on this daemon, stop here: a different folder alone will not isolate
its containers or volumes.

## 3. Create `.env` once

Read `.env.example` for the available settings. In a clean Bash shell, run this block **once**.
It refuses to overwrite an existing `.env` and writes the generated secrets directly to the file.

```bash
(
  set -euC
  umask 077
  password=$(openssl rand -hex 24)
  auth=$(openssl rand -base64 48)
  key=$(openssl rand -base64 32)
  cat > .env <<EOF
SERVER_NAME=Yana
PUBLIC_URL=http://localhost:3000
YANA_PORT=3000
YANA_DIRECT_PORT=3443
BACKUP_DIR=./backups
POSTGRES_PASSWORD=$password
AUTH_SECRET=$auth
SECRETS_KEY=$key
EOF
)
```

Keep `.env` private and save a secure copy. The database password must match the existing database.
Losing `SECRETS_KEY` makes saved credentials unreadable. Never regenerate these values on restart or
upgrade. Check that exported shell variables do not override `.env`.

Edit `.env` before starting:

- Set `PUBLIC_URL` to the exact browser origin, including scheme and any nonstandard port. `localhost`
  works only from the server itself. For another device, use an address it can reach, such as
  `http://192.168.1.10:3000` on a trusted LAN or `https://yana.example.org` behind your proxy.
  List any additional trusted browser origins in `EXTRA_ORIGINS`, separated by commas.
- `YANA_PORT` is the host web port. `YANA_DIRECT_PORT` is the separate port apps use for direct local
  connections with Yana Cloud. Choose two free ports. Changing `PUBLIC_URL` alone does not change
  which ports Docker publishes or enable HTTPS.
- `BACKUP_DIR` is a **host** path. Create `./backups` with `mkdir backups`, or use an absolute path
  such as `/mnt/storage/yana-backups`. For network storage, mount it before starting Yana and confirm
  the mount is present after reboots. Use a dedicated directory writable by UID/GID `1000:1000` inside
  the server container. Rootless Docker may map these to different host IDs.

Compose stores PostgreSQL and uploaded files in the `postgres` and `files` named volumes. Copying the
installation directory alone misses them. Avoid `docker compose down -v`: it removes these volumes.

## 4. Decide whether to enable assistant computers

Skip to step 5 to leave computers off. This also disables processing Word, Excel and PowerPoint files.

**The computers service gets control of the Docker daemon through its socket.** With rootful Docker
that can give it root access to the host. Enable it only on a host where you accept this risk.
The default **Open** network also lets assistants' computers reach the host and private network.

To enable computers, verify the local Docker socket path first. The usual path is `/var/run/docker.sock`;
rootless Docker may use `/run/user/1000/docker.sock`. Substitute the actual path and run once:

```bash
(
  set -eu
  socket=/var/run/docker.sock
  test -S "$socket"
  secret=$(openssl rand -hex 32)
  printf 'COMPOSE_PROFILES=computers\nDOCKER_SOCKET=%s\nCOMPUTERS_SECRET=%s\n' \
    "$socket" "$secret" >> .env
)
```

For **Restricted** access, run the following before starting Compose. This changes the host firewall,
installs a systemd service to reapply the rules and writes the network mode to `.env`. It requires
rootful Linux Docker with systemd and iptables. Docker Desktop, rootless Docker and Docker's nftables
backend are unsupported.

```sh
sudo ./scripts/restrict-computers.sh on
```

Do not set `COMPUTERS_NETWORK=restricted` by hand. If the command fails, stop here or remove the three
computer settings before continuing. Proceed without the rules only if you explicitly accept Open
access. In Restricted mode, computers refuse to start if Yana cannot verify the block.

## 5. Start Yana and create the admin account

Run each command only after the previous one succeeds:

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

Wait for `postgres` and `server` to become healthy. The first database migration can take several
minutes. With computers enabled, `computer-image` exits successfully once its image is ready.
If startup fails, check `docker compose logs server postgres` and check for port conflicts.

Check that the server can write backups:

```sh
docker compose exec -T server test -w /data/backups
```

Success is silent. If it fails, verify the mount and permissions. For a dedicated local backup folder
only, you can change its ownership with `docker compose exec -T --user 0 server chown 1000:1000 /data/backups`.
This changes the host directory too. For a network share, set permissions on the storage server.
Repeat the write check.

In a private terminal, run:

```sh
docker compose exec server yana setup-link
```

Open the printed link to create the admin account and finish setup. Anyone with the link can claim
the server. It works once, within three days. Running the command again or
restarting the server invalidates previous links; the server prints the new one in its log.
Once an admin exists, sign in at `PUBLIC_URL`.

## Maintenance

**Backups.** In **Settings → This server → Backups**, save the recovery key separately from the backups,
choose whether to include computer files, and run a backup. Verify the completed folder on the host
and keep an off-host copy. You need the matching recovery key to restore it. If you change `BACKUP_DIR`,
run `docker compose up -d` and repeat the write check. Existing backups stay in the old folder.

**Updates.** Back up first and wait for the backup to finish. Run `./install.sh update` from the
installation directory. This maintenance command runs the release updater without the installation
questions. It needs the local Docker socket and write access to the installation directory. It replaces
the packaged Compose file and scripts, so keep settings in `.env`. Pulling the current pinned images
alone will not upgrade Yana. If interrupted, rerun the update command. Keep `.update` and the updater
container intact so recovery can finish.

**Plugin catalog.** Yana downloads the catalog of plugins once a day. To download it now, run
`docker compose exec server yana refresh-plugins`, then reload Yana in the browser.

**Whole-server restore.** Use an installed release at least as new as the backup. Enable computers if
you need to restore their files. Stop the original server if moving to another host. Allow downtime
and space for both the current data and the incoming backup. Run the following maintenance command,
replacing the example path with the completed backup folder:

```sh
./install.sh restore "./backups/<date>"
```

Enter the recovery key when prompted. Confirming replaces current data, including accounts and
passwords, with the backup. Newer changes are lost. The destination keeps its address, ports and
database password; the restore replaces `AUTH_SECRET` and `SECRETS_KEY` in `.env`. If interrupted
during replacement, rerun the same restore command before starting Yana manually. Afterward, save
the updated `.env` securely, sign in with the password from the backup and review paused routines
before enabling them again. Restore a single computer from **Backups** in Yana instead.

Restoring the whole server stops managed plugins, including those installed since the backup.
Restored installations stay paused until their owners enable them. Plugin data stays on the
original machine. The backup does not include it or move it to a new host.
