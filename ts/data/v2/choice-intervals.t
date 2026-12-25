-- Pick a terrain first. Then pick a route as one joint decision.
+land bay, +land hill, +land quay
  +terrain bay coast, +terrain quay coast, +terrain hill inland
  +road bay hill, +road quay bay, +road hill quay
  ~journey red

-- Base rule: pick a starting point.
journey S, ?(source S A : land A)

-- Extend the same decision with a second slot, sharing its deadline.
source S A, ?(^destination S B : road A B)

-- An earlier decision by a different rule restricts the starting terrain.
source S A, ?(~pick-terrain S T : terrain _ T)
source S A, >pick-terrain S T, is T K, ?(: terrain A K)

-- Resume in the enclosing journey, not inside either named choice.
journey S, >source S A, >destination S B, is A X, is B Y
  +travel S X Y
