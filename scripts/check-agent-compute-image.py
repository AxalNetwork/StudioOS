# D4557: local-only image build, isolation tests, scan, SBOM and synthetic
# profile evidence. D10419: capture first, verdict last.
"""D4557: local-only immutable image build, isolation tests, scan, SBOM and synthetic profile measurements.

D10419: every phase records what it did before anything decides pass or fail.
The scan writes its report with exit code 0, the SBOM is generated from the same
image, and only then do the recorded findings decide the verdict (any HIGH or
CRITICAL, as before). `phase-status.json` is written on every exit path, with one
entry per phase: `passed`, `failed`, `absent` (the phase ran but left no file),
or `not_run` with the phase that stopped it. The exit code is non-zero whenever
a phase did not pass or a blocking finding exists, after the files are written.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

PHASES = ['build', 'isolation_tests', 'scan', 'sbom', 'profile']
BLOCKING = {'HIGH', 'CRITICAL'}


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def blocking_findings(scanned):
    """Every HIGH or CRITICAL finding the scan recorded, one line each."""
    found = []
    for result in scanned.get('Results') or []:
        for vuln in result.get('Vulnerabilities') or []:
            if vuln.get('Severity') in BLOCKING:
                found.append({'id': vuln.get('VulnerabilityID'), 'severity': vuln.get('Severity'),
                              'package': vuln.get('PkgName'), 'installed': vuln.get('InstalledVersion'),
                              'fixed': vuln.get('FixedVersion'), 'target': result.get('Target')})
    return found


def scanner_identity(trivy):
    """The scanner version and vulnerability database it reports, so two runs compare."""
    try:
        reported = json.loads(subprocess.check_output([trivy, '--version', '--format', 'json']))
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        return {'version': None, 'vulnerability_db': None, 'unreadable': str(error)[:200]}
    db = reported.get('VulnerabilityDB') or {}
    return {'version': reported.get('Version'),
            'vulnerability_db': {key: db.get(key) for key in ['Version', 'UpdatedAt', 'NextUpdate', 'DownloadedAt']} if db else None}


class Phases:
    """One entry per phase; written to phase-status.json however the run ends."""

    def __init__(self, output):
        self.output = output
        self.status = {name: {'status': 'not_run', 'stopped_by': None} for name in PHASES}
        self.extra = {}

    def passed(self, name, **detail):
        self.status[name] = {'status': 'passed', **detail}

    def failed(self, name, reason, **detail):
        self.status[name] = {'status': 'failed', 'reason': str(reason)[:500], **detail}

    def absent(self, name, path):
        self.status[name] = {'status': 'absent', 'reason': path.name + ' was not written'}

    def stop_after(self, name):
        for later in PHASES[PHASES.index(name) + 1:]:
            if self.status[later]['status'] == 'not_run':
                self.status[later] = {'status': 'not_run', 'stopped_by': name}

    def ok(self):
        return all(entry['status'] == 'passed' for entry in self.status.values())

    def write(self):
        failing = [name for name in PHASES if self.status[name]['status'] != 'passed']
        body = {'verdict': 'passed' if not failing else 'failed', 'failing_phases': failing,
                'phases': self.status, **self.extra}
        (self.output / 'phase-status.json').write_text(json.dumps(body, indent=2) + '\n')
        # The same verdict in the log, so a red run names its phase and findings even
        # where the evidence directory is not kept.
        for name in PHASES:
            entry = self.status[name]
            detail = entry.get('reason') or (f"stopped by {entry['stopped_by']}" if entry.get('stopped_by') else '')
            print(f"phase {name}: {entry['status']}" + (f' ({detail})' if detail else ''), file=sys.stderr)
            for f in entry.get('findings') or []:
                print(f"  {f['severity']} {f['id']} {f['package']} {f['installed']} (fixed: {f['fixed'] or 'none'}) in {f['target']}", file=sys.stderr)
        print(f"verdict: {body['verdict']}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='studioos-agent-compute:local')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--trivy', default='trivy')
    parser.add_argument('--ca-file', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    output = args.output.resolve(); output.mkdir(parents=True, exist_ok=True)
    phases = Phases(output)
    evidence = {'local_image_id': None, 'image_bytes': None, 'scanner': None, 'synthetic_local_only': True,
                'hosted_preview': 'pending owner gate', 'cost': None, 'samples': []}
    try:
        capture(args, root, output, phases, evidence)
    finally:
        phases.extra = {'local_image_id': evidence['local_image_id'], 'scanner': evidence['scanner']}
        phases.write()
        if evidence['local_image_id']:
            (output / 'evidence.json').write_text(json.dumps(evidence, indent=2) + '\n')
    return 0 if phases.ok() else 1


def capture(args, root, output, phases, evidence):
    # Build. Nothing after it can run without the image.
    build = ['docker', 'build', '--platform', 'linux/amd64', '-t', args.image, '-f', str(root / 'agent-compute/Dockerfile')]
    if args.ca_file: build += ['--secret', 'id=proxy_ca,src=' + str(args.ca_file.resolve())]
    try:
        run(build + [str(root / 'agent-compute')])
        inspect = json.loads(subprocess.check_output(['docker', 'image', 'inspect', args.image]))[0]
    except (OSError, subprocess.CalledProcessError, ValueError, IndexError, KeyError) as error:
        phases.failed('build', error); phases.stop_after('build'); return
    image_id = inspect['Id']  # Local configuration ID; NOT a registry's deployable OCI manifest digest.
    evidence['local_image_id'] = image_id; evidence['image_bytes'] = inspect.get('Size')
    phases.passed('build', local_image_id=image_id)

    common = ['docker', 'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '16']
    try:
        run(common + ['--memory', '1g', '--cpus', '.25', '--mount', 'type=bind,src=' + str(root / 'agent-compute/test_runner.py') + ',dst=/tests/test_runner.py,readonly',
                      '--env', 'PYTHONPATH=/app', image_id, 'python', '/tests/test_runner.py'])
        phases.passed('isolation_tests')
    except (OSError, subprocess.CalledProcessError) as error:
        phases.failed('isolation_tests', error)

    # Scan: record with exit code 0; the findings decide below, once the SBOM exists too.
    evidence['scanner'] = scanner_identity(args.trivy)
    scan = [args.trivy, 'image', '--db-repository', 'ghcr.io/aquasecurity/trivy-db:2', '--scanners', 'vuln']
    scan_file, sbom_file = output / 'scan.json', output / 'sbom.json'
    findings, scan_error = None, None
    try:
        run(scan + ['--severity', 'HIGH,CRITICAL', '--exit-code', '0', '--format', 'json', '--output', str(scan_file), image_id])
    except (OSError, subprocess.CalledProcessError) as error:
        scan_error = error
    if not scan_file.exists():
        if scan_error: phases.failed('scan', scan_error)
        else: phases.absent('scan', scan_file)
    else:
        try:
            scanned = json.loads(scan_file.read_text())
            if scanned.get('Metadata', {}).get('OS', {}).get('Family') != 'debian':
                raise RuntimeError('Runtime OS was not recognized; refusing an incomplete scan')
            findings = blocking_findings(scanned)
            if scan_error: phases.failed('scan', scan_error)
        except (ValueError, RuntimeError) as error:
            phases.failed('scan', error)

    # SBOM, from the same image, whatever the scan found.
    try:
        run(scan + ['--format', 'cyclonedx', '--output', str(sbom_file), image_id])
        if not sbom_file.exists():
            phases.absent('sbom', sbom_file)
        else:
            sbom = json.loads(sbom_file.read_text())
            lock = json.loads((root / 'agent-compute/source-lock.json').read_text())
            evidence['source_lock'] = lock
            sbom.setdefault('components', []).extend([
                {'type': 'application', 'name': 'CPython', 'version': lock['python']['version'], 'purl': 'pkg:generic/cpython@' + lock['python']['version'],
                 'properties': [{'name': 'build:immutable-builder', 'value': lock['python']['builder']}]},
                {'type': 'library', 'name': 'zlib', 'version': lock['zlib']['version'], 'purl': 'pkg:generic/zlib@' + lock['zlib']['version'],
                 'hashes': [{'alg': 'SHA-256', 'content': lock['zlib']['sha256']}], 'externalReferences': [{'type': 'distribution', 'url': lock['zlib']['url']}]},
            ])
            sbom_file.write_text(json.dumps(sbom, indent=2) + '\n')
            phases.passed('sbom')
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError) as error:
        if sbom_file.exists(): phases.failed('sbom', error)
        else: phases.absent('sbom', sbom_file)

    # The verdict on the scan, now that both files are written.
    if phases.status['scan']['status'] == 'not_run' and findings is not None:
        if findings: phases.failed('scan', f'{len(findings)} HIGH or CRITICAL finding(s)', findings=findings)
        else: phases.passed('scan', findings=[])

    # A deny-network synthetic calculation. This measures local process/container startup;
    # no Cloudflare cold-start, throughput, residency or invoice estimate is inferred.
    command = "import json;from runner import run_job;print(json.dumps(run_job({'workload':'python','operation':'sum','inputs':[{'name':'values.json','data':'WzEsMiwzXQ=='}]})))"
    try:
        for cpu, memory in [('.25', '512m'), ('.5', '1g')]:
            for _ in range(3):
                start = time.monotonic()
                result = json.loads(subprocess.check_output(common + ['--cpus', cpu, '--memory', memory, image_id, 'python', '-c', command]))
                if result['outcome'] != 'succeeded': raise RuntimeError('Profile calculation failed')
                evidence['samples'].append({'cpu_limit': cpu, 'memory_limit': memory, 'local_container_wall_ms': round((time.monotonic() - start) * 1000),
                                            **{key: result[key] for key in ['cpu_ms', 'wall_ms', 'peak_rss_bytes']}})
        phases.passed('profile', samples=len(evidence['samples']))
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, RuntimeError) as error:
        phases.failed('profile', error)


if __name__ == '__main__': sys.exit(main())
