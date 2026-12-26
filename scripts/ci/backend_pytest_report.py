"""#10239: pytest collection/execution audit and independent JUnit reconciliation."""
import ast
from collections import Counter
import json
import os
from pathlib import Path
import sys

FILES = (
    'backend/tests/test_codeql_d476.py',
    'backend/tests/test_funds_analytics_route.py',
    'backend/tests/test_scan_fixes_backend.py',
    'backend/tests/test_scan_remediation_backend.py',
    'tests/test_brand_svg_sanitize.py',
    'tests/test_captable_project_upsert.py',
    'tests/test_captable_variants.py',
    'tests/test_db_guards.py',
    'tests/test_network_introductions.py',
    'tests/test_organizations.py',
    'tests/test_score_integrity.py',
)


def pytest_addoption(parser):
    parser.addoption('--audit-report', required=True, help='Write collection/execution evidence here')


def pytest_configure(config):
    config._backend_audit = {'collected': [], 'reports': [], 'deselected': 0, 'collection_errors': 0}


def pytest_collection_finish(session):
    session.config._backend_audit['collected'] = [item.nodeid for item in session.items]


def pytest_deselected(items):
    if items:
        items[0].config._backend_audit['deselected'] += len(items)


class Reports:
    def __init__(self, audit):
        self.audit = audit

    def pytest_collectreport(self, report):
        if report.failed:
            self.audit['collection_errors'] += 1

    def pytest_runtest_logreport(self, report):
        self.audit['reports'].append({'id': report.nodeid, 'when': report.when, 'outcome': report.outcome})


def pytest_sessionstart(session):
    session.config.pluginmanager.register(Reports(session.config._backend_audit))


def pytest_sessionfinish(session, exitstatus):
    audit = session.config._backend_audit
    audit['exitstatus'] = int(exitstatus)
    audit['functions'] = {
        file: sum(isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith('test_')
                  for node in ast.walk(ast.parse(Path(file).read_text())))
        for file in FILES
    }
    target = Path(session.config.getoption('--audit-report'))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(audit, indent=2) + '\n')


def junit_identity(nodeid):
    """Match pytest's JUnit naming without splitting inside a parameter id."""
    address, bracket, parameters = nodeid.partition('[')
    parts = address.split('::')
    assert len(parts) >= 2, 'invalid test address'
    module = parts[0].replace('/', '.')
    if module.endswith('.py'):
        module = module[:-3]
    return '.'.join([module] + parts[1:-1]), parts[-1] + bracket + parameters


def reconcile(audit, xml):
    """Never count collection, setup errors, skips or a missing report as passed calls."""
    ids = audit['collected']
    assert ids and len(ids) == len(set(ids)), 'empty or duplicate collection'
    assert {x.split('::')[0] for x in ids} == set(FILES), 'expected eleven files'
    assert set(audit['functions']) == set(FILES) and sum(audit['functions'].values()) == 69, 'test function inventory changed; review the case counts'
    assert audit['deselected'] == audit['collection_errors'] == 0, 'deselection or collection errors'
    reports = audit['reports']
    assert all(r['id'] in ids and r['when'] in ('setup', 'call', 'teardown') and r['outcome'] in ('passed', 'failed', 'skipped') for r in reports), 'unknown report'
    assert len({(r['id'], r['when']) for r in reports}) == len(reports), 'duplicate phase report'
    assert not any(r['outcome'] == 'skipped' for r in reports), 'skipped case'
    by_id = {key: {r['when']: r['outcome'] for r in reports if r['id'] == key} for key in ids}
    assert all('setup' in phases and 'teardown' in phases and ('call' in phases or phases['setup'] == 'failed') for phases in by_id.values()), 'unexecuted or incomplete case'
    cases = list(xml.iter('testcase'))
    expected = Counter(junit_identity(key) for key in ids)
    actual = Counter((c.get('classname'), c.get('name')) for c in cases)
    assert actual == expected, 'JUnit does not match collected identities'
    assert not any(c.find('skipped') is not None for c in cases), 'JUnit skipped case'
    failed = sum(c.find('failure') is not None for c in cases)
    errors = sum(c.find('error') is not None for c in cases)
    assert failed == sum(p.get('call') == 'failed' for p in by_id.values()), 'failure count mismatch'
    assert errors == sum(p['setup'] == 'failed' or p['teardown'] == 'failed' for p in by_id.values()), 'error count mismatch'
    summary = {'functions': 69, 'collected': len(ids), 'completed': len(cases),
               'call_executed': sum('call' in p for p in by_id.values()),
               'passed': len(cases) - failed - errors, 'failed': failed, 'errors': errors,
               'skipped': 0, 'deselected': 0}
    return summary


def read_junit(path):
    """Treat even CI-produced XML as untrusted: prohibit DTDs and all entities."""
    from defusedxml.ElementTree import parse
    return parse(path, forbid_dtd=True, forbid_entities=True, forbid_external=True).getroot()


def main(args):
    audit = json.loads(Path(args[0]).read_text())
    summary = reconcile(audit, read_junit(args[1]))
    line = 'Backend pytest: ' + ', '.join(f'{k}={v}' for k, v in summary.items())
    print(line)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as out:
            out.write(line + '\n\nCompleted includes setup failures; call_executed counts actual test bodies.\n')
    return int(audit['exitstatus'] != 0 or summary['failed'] != 0 or summary['errors'] != 0)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
