/**
 * Module that exports a function that takes a list of specifications as input
 * and computes, for each of them, the name of the organization and groups
 * within that organization that develop the specification.
 *
 * The function needs an authentication token for the GitHub API.
 */

import Octokit from "./octokit.js";
import parseSpecUrl from "./parse-spec-url.js";
import fetchJSON from "./fetch-json.js";


/**
 * We will very likely need to use group information from the validate-repos
 * project which compiles w3c.json files across repositories.
 */
let w3cGroups = null;


function hasRepo(group, fullName) {
  const name = fullName.toLowerCase();
  return group?.repos?.some(repo => repo.fullName?.toLowerCase() === name);
}


/**
 * A /TR URL may appear under several groups, or under a group that no
 * longer maintains the repository. Leave those URLs to the W3C API.
 */
async function fetchTRGroups(groups) {
  const byUrl = new Map();
  const repos = await fetchJSON(
    "https://w3c.github.io/spec-dashboard/repo-map.json"
  );
  for (const [repo, specs] of Object.entries(repos ?? {})) {
    for (const spec of specs) {
      const group = groups[spec.group];
      const match = !byUrl.has(spec.url) && hasRepo(group, repo);
      byUrl.set(spec.url, match ? group : null);
    }
  }
  return byUrl;
}


/**
 * Exports main function that takes a list of specs (with a url property)
 * as input, completes entries with an "organization" property that contains the
 * name of the organization such as W3C, WHATWG, IETF, Khronos Group,
 * Ecma International, and a "groups" property that contains an array of objects
 * that describe the groups responsible for the spec.
 * 
 * The function preserves the properties if they have already been provided in
 * the input array.
 *
 * The options parameter is used to specify the GitHub API
 * authentication token.
 */
export default async function (specs, options) {
  // Maintain a cache of fetched resources in memory to avoid sending the
  // same fetch request again and again
  const cache = {};
  let trGroups;

  for (const spec of specs) {
    if (options?.skipSpecs?.includes(spec.url) ||
        (spec.__last?.standing === 'discontinued' &&
          (!spec.standing || spec.standing === 'discontinued'))) {
      spec.organization = spec.__last.organization;
      spec.groups = spec.__last.groups;
      continue;
    }
    const info = parseSpecUrl(spec.url);
    if (!info) {
      // For IETF documents, retrieve the group info from datatracker
      const ietfName =
        spec.url.match(/rfc-editor\.org\/info\/([^\/]+)/) ??
        spec.url.match(/datatracker\.ietf\.org\/doc\/html\/([^\/]+)/);
      if (ietfName) {
        spec.organization = spec.organization ?? "IETF";
        if (spec.groups) continue;
        const ietfJson = await fetchJSON(`https://datatracker.ietf.org/doc/${ietfName[1]}/doc.json`, options);
        if (ietfJson.group?.type === "WG") {
          spec.groups = [{
            name: `${ietfJson.group.name} Working Group`,
            url: `https://datatracker.ietf.org/wg/${ietfJson.group.acronym}/`
          }];
          continue;
        }
        else if ((ietfJson.group?.type === "Individual") ||
            (ietfJson.group?.type === "Area")) {
          // Document uses the "Individual Submissions" stream, linked to the
          // "none" group in IETF: https://datatracker.ietf.org/group/none/
          // or to an IETF area, which isn't truly a group but still looks like
          // one. That's fine, let's reuse that info.
          spec.groups = [{
            name: ietfJson.group.name,
            url: `https://datatracker.ietf.org/wg/${ietfJson.group.acronym}/`
          }];
          continue;
        }
        else {
          throw new Error(`Could not derive IETF group for ${spec.url}.
            Unknown group type found in https://datatracker.ietf.org/doc/${ietfName[1]}/doc.json`);
        }
      }

      if (!spec.groups) {
        throw new Error(`Cannot extract any useful info from ${spec.url}`);
      }
    }

    if (info && info.owner === "whatwg") {
      // Note: the WHATWG database does not appear to list side specs that are
      // under a main one, such as bluetooth-scanning under bluetooth. The use
      // of `startsWith` below makes the code look at the main one.
      const workstreams = await fetchJSON("https://raw.githubusercontent.com/whatwg/sg/main/db.json", options);
      const workstream = workstreams.workstreams.find(ws => ws.standards.find(s => spec.url.startsWith(s.href)));
      if (!workstream) {
        throw new Error(`No WHATWG workstream found for ${spec.url}`);
      }
      spec.organization = spec.organization ?? "WHATWG";
      spec.groups = spec.groups ?? [{
        name: `${workstream.name} Workstream`,
        url: spec.url
      }];
      continue;
    }

    if (info && info.owner === "tc39") {
      spec.organization = spec.organization ?? "Ecma International";
      spec.groups = spec.groups ?? [{
        name: "TC39",
        url: "https://tc39.es/"
      }];
      continue;
    }

    if (info && info.owner === "khronosgroup") {
      spec.organization = spec.organization ?? "Khronos Group";
      spec.groups = spec.groups ?? [{
        name: "WebGL Working Group",
        url: "https://www.khronos.org/webgl/"
      }];
      continue;
    }

    if (info && info.owner === "w3ctag") {
      spec.groups = spec.groups ?? [{
        name: "Technical Architecture Group",
        url: "https://www.w3.org/2001/tag/"
      }];
    }

    // For the Alliance for Open Media (AOM), let's consider that the Codec WG
    // is the default group, noting that it is not super clear which AOM group
    // develops which spec in practice: https://aomedia.org/about/
    if (info && info.owner === "aomediacodec") {
      spec.organization = spec.organization ?? "Alliance for Open Media";
      spec.groups = spec.groups ?? [{
        name: "Codec Working Group",
        url: "https://aomedia.org/about/#codec-working-group"
      }]
    }



    // All specs that remain should be developed by some W3C group.
    spec.organization = spec.organization ?? "W3C";

    if (!spec.groups) {
      // Get group info from validate-repos if possible to avoid having to
      // send individual network requests for each spec
      if (!w3cGroups) {
        const report = await fetchJSON(
          "https://w3c.github.io/validate-repos/report.json"
        );
        w3cGroups = report.groups;
      }
      const groups = Object.values(w3cGroups)
        .filter(group => hasRepo(group, `${info.owner}/${info.name}`));

      // The shortname of a /TR spec often differs from the repository name.
      if (!groups.length && info.type === "tr") {
        trGroups ??= await fetchTRGroups(w3cGroups).catch(err => {
          console.warn(`[warning] Could not use spec-dashboard: ${err.message}`);
          return new Map();
        });
        const group = trGroups.get(spec.url);
        if (group) {
          groups.push(group);
        }
      }
      spec.groups = groups.map(group => ({
        name: group.name,
        url: group._links.homepage.href
      }));
    }
    if (spec.groups.length === 0) {
      let groups = [];
      if (info.name === "svgwg") {
        groups.push(19480);
      }
      else if (info.type === "tr") {
        // Use the W3C API to find info about /TR specs
        const url = `https://api.w3.org/specifications/${info.name}/versions/latest`;
        let resp = await fetchJSON(url, options);
        if (!resp?._links?.deliverers) {
          throw new Error(`W3C API did not return deliverers for the spec`);
        }
        resp = await fetchJSON(resp._links.deliverers.href, options);

        if (!resp?._links?.deliverers) {
          throw new Error(`W3C API did not return deliverers for the spec`);
        }
        for (const deliverer of resp._links.deliverers) {
          groups.push(deliverer.href);
        }
      }
      else {
        // Use info in w3c.json file, which we'll either retrieve from the
        // repository when one is defined or directly from the spec origin
        let url = null;
        if (info.type === "github") {
          const octokit = new Octokit({ auth: options?.githubToken });
          const cacheId = info.owner + "/" + info.name;
          const repo = cache[cacheId] ??
            await octokit.repos.get({ owner: info.owner, repo: info.name });
          cache[cacheId] = repo;
          const branch = repo?.data?.default_branch;
          if (!branch) {
            throw new Error(`Expected GitHub repository does not exist (${spec.url})`);
          }
          url = new URL(`https://raw.githubusercontent.com/${info.owner}/${info.name}/${branch}/w3c.json`);
        }
        else {
          url = new URL(spec.url);
          url.pathname = "/w3c.json";
        }
        const body = await fetchJSON(url.toString(), options);

        // Note the "group" property is either an ID or an array of IDs
        groups = [body?.group].flat().filter(g => !!g);
      }

      // Retrieve info about W3C groups from W3C API
      // (Note the "groups" array may contain numbers, strings or API URLs)
      for (const id of groups) {
        const url = ('' + id).startsWith("https://") ? id : `https://api.w3.org/groups/${id}`;
        const info = await fetchJSON(url, options);
        spec.groups.push({
          name: info.name,
          url: info._links.homepage.href
        });
      }
    }
  }

  return specs;
};
