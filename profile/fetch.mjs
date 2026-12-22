// Reads public GitHub data into profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const config = JSON.parse(await readFile(here('config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('GITHUB_TOKEN is not set, so nothing was fetched. The cards will use existing or sample data.');
  process.exit(0);
}

async function graphql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const { data, errors } = await res.json();
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  return data;
}

const login = config.username;

// Pull requests and issues go through search with is:public. The plain
// user.pullRequests count includes private ones when the token can see them.
const main = await graphql(
  `query ($login: String!, $prs: String!, $issues: String!) {
    user(login: $login) {
      createdAt
      followers { totalCount }
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
    prs: search(query: $prs, type: ISSUE) { issueCount }
    issues: search(query: $issues, type: ISSUE) { issueCount }
  }`,
  { login, prs: `author:${login} is:pr is:public`, issues: `author:${login} is:issue is:public` },
);
if (!main.user) throw new Error(`No GitHub user called ${login}`);

const repos = [];
for (let after = null; ; ) {
  const { user } = await graphql(
    `query ($login: String!, $after: String) {
      user(login: $login) {
        repositories(first: 100, after: $after, privacy: PUBLIC, ownerAffiliations: OWNER) {
          pageInfo { hasNextPage endCursor }
          nodes {
            name isFork stargazerCount
            languages(first: 50) { edges { size node { name } } }
          }
        }
      }
    }`,
    { login, after },
  );
  repos.push(...user.repositories.nodes);
  if (!user.repositories.pageInfo.hasNextPage) break;
  after = user.repositories.pageInfo.endCursor;
}

// contributionsCollection covers at most one year, so ask once per year.
const firstYear = new Date(main.user.createdAt).getUTCFullYear();
const thisYear = new Date().getUTCFullYear();
const years = Array.from({ length: thisYear - firstYear + 1 }, (_, i) => firstYear + i);
const perYear = await graphql(
  `query ($login: String!) { user(login: $login) { ${years
    .map((y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`)
    .join(' ')} } }`,
  { login },
);
const commits = Object.values(perYear.user).reduce((n, y) => n + y.totalCommitContributions, 0);

// Forks would credit other people's code, so only original repos count here.
const languages = {};
for (const repo of repos) {
  if (repo.isFork || config.excludeFromLanguages?.includes(repo.name)) continue;
  for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
}

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = main.user.contributionsCollection.contributionCalendar;
const data = {
  stats: {
    commits,
    pullRequests: main.prs.issueCount,
    issues: main.issues.issueCount,
    stars: repos.reduce((n, r) => n + r.stargazerCount, 0),
    repos: repos.length,
    followers: main.user.followers.totalCount,
  },
  languages,
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] })),
    ),
  },
};

await mkdir(here('data/'), { recursive: true });
await writeFile(here('data/github.json'), JSON.stringify(data, null, 2) + '\n');
console.log(`Saved data for ${login}:`, data.stats, `${calendar.totalContributions} contributions this year`);
