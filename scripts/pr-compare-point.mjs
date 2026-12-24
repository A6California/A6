/**
 * Where a PR check starts comparing from.
 *
 * In CI the head is GitHub's merge commit: its first parent is the base branch,
 * so the first parent is the right place to compare from. A branch that ends in
 * "merge main into the branch" has two parents too, but its first parent is the
 * branch itself. Comparing from there shows only what main brought in and hides
 * everything the branch changed (A6-665). So the first parent is used only when
 * it is on the base branch; any other head compares from where it left the base.
 */
export function comparePoint(git, base, head) {
  const parents = git(['rev-list', '--parents', '-n', '1', head]).trim().split(/\s+/).slice(1)
  if (parents.length >= 2 && isOnBase(git, parents[0], base)) return parents[0]
  return git(['merge-base', base, head]).trim()
}

function isOnBase(git, commit, base) {
  try {
    git(['merge-base', '--is-ancestor', commit, base])
    return true
  } catch { return false }
}
