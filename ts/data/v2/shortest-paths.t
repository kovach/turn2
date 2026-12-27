-- Single-source shortest distances. The detour through c improves b from
-- 10 to 5, then d from 11 to 6. The cycle back to a cannot improve 0.
#js (add x y) { return x + y; }
#acc distance : node @min-int

source A / distance A 0
distance A D, edge A B W / distance B @js(add D W)

^source a, ^edge a b 10, ^edge a c 2, ^edge c b 3, ^edge b d 1, ^edge d a 1, ~check
check, distance N D, ^answer N D
