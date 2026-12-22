"""Read an offline stratified sample through directory handles. Private pipe on fd 3."""
import collections
import contextlib
import json
import os
import random
import stat
import struct
import sys

GROUPS = {
    'text': 'txt md csv json jsonl html xml css js svg log srt vtt',
    'media': 'mp4 mov webm jpeg jpg png webp wav mp3 m4a flac avif',
    'document': 'pdf docx pptx xlsx',
    'archive': 'gz zip xz zst 7z', 'parquet': 'parquet',
}
EXT = {ext: key for key, values in GROUPS.items() for ext in values.split()}
EXCLUDE = {
    'node_modules', 'vendor', 'library', 'system', 'applications', 'windows',
    'etc', 'proc', 'sys', 'dev', 'bin', 'sbin', 'usr', 'boot', 'run', 'mnt', 'volumes',
    'cache', 'caches', 'tmp', 'build', 'dist', 'target', 'venv', 'icloud',
    'cloudstorage', 'dropbox', 'onedrive', 'google drive', 'lost+found',
}
PRIVATE = (
    'token', 'passw', 'private', 'secret', 'credential', 'ssh', 'key', 'cookie',
    'wallet', 'passport', 'license', 'aadhaar', 'aadhar', 'voter', 'ssn', 'access',
    'tax', 'bank', 'account', 'invoice', 'insurance', 'salary', 'card', 'payment',
    'pan-', 'pan_', 'identity', 'medical', 'hospital', 'health', 'diagnos', 'patient',
    'prescription', 'receipt', 'bill', 'id_rsa', 'otp', 'auth', 'certificate', 'kyc',
    'statement', 'finance', 'payroll', 'budget', 'investment', 'recovery', 'seed',
    '.env', 'backup', 'personal', 'confidential', 'id-proof', 'profile', 'resume',
)
FLAGS = (getattr(stat, 'SF_DATALESS', 0x40000000 if sys.platform == 'darwin' else 0)
         | getattr(stat, 'UF_HIDDEN', 0) | getattr(stat, 'SF_RESTRICTED', 0))
OPEN = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
DIR = OPEN | os.O_DIRECTORY
MAX_ENTRIES = 100_000


def reject(name):
    """Narrow the sample regardless of the caller's --include selection."""
    name = name.casefold()
    return (name.startswith('.') or name in EXCLUDE or any(x in name for x in PRIVATE)
            or name.endswith(('.app', '.bundle', '.photoslibrary', '.git', '.pkg', '.framework')))


def excluded(s, dev):
    return s.st_dev != dev or getattr(s, 'st_flags', 0) & FLAGS or not s.st_mode & 0o444


def repository(fd):
    for name in ('.git', '.hg', '.svn', '.bzr'):
        try:
            os.stat(name, dir_fd=fd, follow_symlinks=False)
            return True
        except FileNotFoundError:
            pass
    return False


def mount_id(fd):
    # st_dev alone misses bind mounts on Linux. Fail closed if /proc is unavailable.
    if sys.platform == 'linux':
        with open(f'/proc/self/fdinfo/{fd}', encoding='ascii') as meta:
            for line in meta:
                if line.startswith('mnt_id:'):
                    return int(line.split()[1])
        raise OSError('Missing mount information')
    return os.fstat(fd).st_dev


def signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns,
            info.st_nlink, info.st_mode, getattr(info, 'st_flags', 0))


@contextlib.contextmanager
def open_dir(parent, name, inode=None):
    fd = os.open(name, DIR, dir_fd=parent)
    try:
        if inode is not None and (not os.path.samestat(os.fstat(fd), inode) or mount_id(fd) != mount_id(parent)):
            raise OSError('Directory changed')
        yield fd
    finally:
        os.close(fd)


def root_handle(path, stack):
    # Reject symlinks even in ancestors and avoid normalizing through '..'.
    if not path or '..' in path.split('/') or path.startswith('//'):
        raise ValueError()
    path = os.path.abspath(path)
    if path in ('/', os.path.expanduser('~'), '/Users', '/private', '/home', '/var', '/tmp') or path.split('/')[1] in EXCLUDE - {'tmp'}:
        raise ValueError()
    fd = stack.enter_context(open_dir(None, '/'))
    for component in path.strip('/').split('/'):
        if component.startswith('.'):
            raise ValueError()
        fd = stack.enter_context(open_dir(fd, component))
    if reject(os.path.basename(path)) or repository(fd) or getattr(os.fstat(fd),'st_flags',0) & FLAGS:
        raise ValueError()
    return fd


def collect(root, options, skips):
    dev = os.fstat(root).st_dev
    buckets = collections.defaultdict(list)
    include = set(options['include'])
    if include - EXT.keys() - GROUPS.keys():
        raise ValueError()
    entries = 0

    def recurse(fd, ancestors):
        nonlocal entries
        if len(ancestors) > 24 or entries >= MAX_ENTRIES:
            skips['bounded'] += 1
            return
        with os.scandir(fd) as listing:
            for item in listing:
                if entries >= MAX_ENTRIES:
                    skips['bounded'] += 1
                    return
                entries += 1
                name = item.name
                if reject(name):
                    skips['filtered'] += 1
                    continue
                try:
                    s = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if excluded(s, dev):
                        skips['excluded'] += 1
                    elif stat.S_ISDIR(s.st_mode):
                        with open_dir(fd, name, s) as child:
                            if repository(child):
                                skips['filtered'] += 1
                            else:
                                recurse(child, ancestors + ((name, s),))
                    elif (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or
                          s.st_size > options['maxFile'] or (s.st_size and s.st_blocks == 0)):
                        skips['excluded'] += 1
                    else:
                        ext = name.casefold().rpartition('.')[2]
                        kind = EXT.get(ext)
                        if kind is None or (include and ext not in include and kind not in include):
                            skips['filtered'] += 1
                            continue
                        bucket = (kind, s.st_size >= 64*1024, s.st_size >= 1024*1024)
                        buckets[bucket].append((ancestors, name, s))
                except OSError:
                    skips['unreadable'] += 1
    recurse(root, ())
    return buckets


def sample(buckets, options, skips):
    rng = random.Random(options['seed'])
    selected, remaining = [], options['maxTotal']
    for group in buckets.values():
        group.sort(key=lambda x: (tuple(i[0] for i in x[0]), x[1]))
        rng.shuffle(group)
    keys = sorted(buckets)
    while keys and len(selected) < options['maxFiles']:
        rng.shuffle(keys)
        for key in keys:
            entry = buckets[key].pop()
            if entry[-1].st_size <= remaining:
                selected.append(entry)
                remaining -= entry[-1].st_size
                if len(selected) == options['maxFiles']:
                    break
            else:
                skips['budget'] += 1
        keys = [k for k in keys if buckets[k]]
    skips['budget'] += sum(map(len, buckets.values()))
    return selected


def read_checked(root, fields):
    """Revalidate identity on all opens and check the path again after the read."""
    ancestors, name, before = fields
    with contextlib.ExitStack() as stack:
        fd = root
        if repository(fd):
            return None
        for directory, prior in ancestors:
            fd = stack.enter_context(open_dir(fd, directory, prior))
            if repository(fd) or excluded(os.fstat(fd), before.st_dev):
                return None
        if signature(os.stat(name, dir_fd=fd, follow_symlinks=False)) != signature(before):
            return None
        with os.fdopen(os.open(name, OPEN, dir_fd=fd), 'rb') as file:
            if mount_id(fd) != mount_id(file.fileno()) or signature(os.fstat(file.fileno())) != signature(before):
                return None
            raw = file.read(before.st_size + 1)
            if (len(raw) != before.st_size or signature(os.fstat(file.fileno())) != signature(before)
                    or signature(os.stat(name, dir_fd=fd, follow_symlinks=False)) != signature(before)):
                return None
            return raw


def main():
    if sys.platform not in ('darwin', 'linux'):
        raise OSError()
    options = json.load(sys.stdin)
    skips = collections.Counter()
    with contextlib.ExitStack() as stack:
        root = root_handle(options['root'], stack)
        out = stack.enter_context(os.fdopen(3, 'wb'))
        items = sample(collect(root, options, skips), options, skips)
        if not options['dryRun']:
            for fields in items:
                try:
                    data = read_checked(root, fields)
                    if data is None:
                        skips['changed'] += 1
                        continue
                except OSError:
                    skips['unreadable'] += 1
                    continue
                out.write(struct.pack('>I', len(data)))
                out.write(data)
                del data
        report = dict(selected=len(items), selectedBytes=sum(x[-1].st_size for x in items),
                      skipped=dict(skips))
        out.write(struct.pack('>I', 0xffffffff))
        out.write(json.dumps(report).encode('ascii'))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit(1)  # Do not print paths, exceptions or data.
