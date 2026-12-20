'use strict';

/**
 * tests/_tool/exporters/sarif.js
 * SARIF 2.1.0 security findings exporter across Rings 0, 3, and 7.
 */

function toSarif(runResult) {
  const secFailures = (runResult.failures || []).filter((f) => [0, 3, 7].includes(f.ring));
  const explicit = runResult.securityFindings || [];

  const results = [
    ...explicit.map((sf) => ({
      ruleId: sf.ruleId || 'MUSTER-SEC',
      level: sf.severity === 'P0' || sf.severity === 'P1' ? 'error' : 'warning',
      message: { text: sf.message || sf.title },
      locations: sf.file ? [{ physicalLocation: { artifactLocation: { uri: sf.file } } }] : [],
    })),
    ...secFailures.map((f) => ({
      ruleId: `MUSTER-R${f.ring}`,
      level: f.ring === 7 ? 'error' : 'warning',
      message: { text: `${f.title}: ${f.error || 'failed'}` },
      locations: [{ physicalLocation: { artifactLocation: { uri: f.file } } }],
    })),
  ];

  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'muster-test',
          version: '2.0.0',
          informationUri: 'https://github.com/x-rag-x/eams-project',
        },
      },
      results,
    }],
  }, null, 2);
}

module.exports = { toSarif };
