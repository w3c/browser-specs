import { it } from "node:test";
import assert from "node:assert";
import fetchGroups from "../src/fetch-groups.js";

// Keep these fixtures separate from the live tests: fetchJSON caches by URL.
it("uses spec-dashboard for unambiguous /TR URLs confirmed by validate-repos", async t => {
  const tr = "https://www.w3.org/TR/";
  const api = "https://api.w3.org";
  const group = {
    name: "Example Working Group",
    repos: [{ fullName: "w3c/Drafts" }],
    _links: { homepage: { href: "https://www.w3.org/groups/wg/example/" } }
  };
  const other = {
    name: "Other Working Group",
    repos: [{ fullName: "w3c/drafts" }],
    _links: { homepage: { href: "https://www.w3.org/groups/wg/other/" } }
  };
  const responses = {
    "https://w3c.github.io/validate-repos/report.json": { groups: { 1: group, 2: other } },
    "https://w3c.github.io/spec-dashboard/repo-map.json": {
      "w3c/drafts": [
        { url: `${tr}example-1/`, group: 1 },
        { url: `${tr}joint/`, group: 1 },
        { url: `${tr}joint/`, group: 2 }
      ],
      "w3c/former": [{ url: `${tr}moved/`, group: 1 }]
    },
    [`${api}/groups/wg/current`]: {
      name: "Current Working Group",
      _links: { homepage: { href: "https://www.w3.org/groups/wg/current/" } }
    }
  };
  for (const name of ["joint", "moved"]) {
    const version = `${api}/specifications/${name}/versions/latest`;
    const deliverers = `${version}/deliverers`;
    responses[version] = { _links: { deliverers: { href: deliverers } } };
    responses[deliverers] = {
      _links: { deliverers: [{ href: `${api}/groups/wg/current` }] }
    };
  }
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(responses[url], `Unexpected request to ${url}`);
    return Response.json(responses[url]);
  });

  const specs = ["example-1", "joint", "moved"].map(name => ({ url: `${tr}${name}/` }));
  const [example, joint, moved] = await fetchGroups(specs);
  assert.deepStrictEqual(example.groups, [{ name: group.name, url: group._links.homepage.href }]);
  assert.deepStrictEqual(joint.groups, [{
    name: "Current Working Group", url: "https://www.w3.org/groups/wg/current/"
  }]);
  assert.deepStrictEqual(moved.groups, joint.groups);
});
