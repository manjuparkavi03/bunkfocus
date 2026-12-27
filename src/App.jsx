import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/* =========================================================================
   BunkFocus - one-file app. Every bit of state lives in localStorage.
   Dates are easy to move: edit EXAM and START below.
   ========================================================================= */

const EXAM = new Date(2027, 0, 10, 0, 0, 0); // Jan 10, 2027, device local time
const START = new Date(2026, 11, 28); // Dec 28, 2026 = day 1 of the plan
const DAYS = 14;
const STREAK_MIN = 25; // focused minutes that light up a day in the streak grid
const PRESETS = [15, 35, 50];
const MS_DAY = 86400000;

/* ----------------------------- small helpers ---------------------------- */
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const planDate = (i) => new Date(START.getFullYear(), START.getMonth(), START.getDate() + i);
const todayIndex = () => {
  const n = new Date();
  return Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - START) / MS_DAY);
};
const fmtDay = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const fmtWeekday = (d) => d.toLocaleDateString('en-IN', { weekday: 'short' });
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
const mmss = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
};
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const j = String.raw; // keeps Java backslashes exactly as typed

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/* ------------------------- localStorage-backed state -------------------- */
function useLocal(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem('bunkfocus:' + key);
      return raw === null ? initial : JSON.parse(raw);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('bunkfocus:' + key, JSON.stringify(value));
    } catch {
      /* storage full or blocked: the app keeps working in memory */
    }
  }, [key, value]);
  return [value, setValue];
}

/* ------------------------ Web Audio: noise + chime ---------------------- */
const audio = (() => {
  let ctx = null;
  let master = null;
  let vol = 0.5;
  let noiseShort = null;
  let dropTimer = null;
  const layers = {};

  function ensure() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = vol;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  // Builds a stereo buffer that loops without a click: the tail is cross-faded
  // into the samples that precede the head.
  function loopBuffer(seconds, gen) {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const f = Math.floor(rate * 0.25);
    const buf = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const raw = gen(len + f);
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = raw[f + i];
      for (let i = 0; i < f; i++) {
        const t = i / f;
        d[len - f + i] = raw[len + i] * (1 - t) + raw[i] * t;
      }
    }
    return buf;
  }

  const brownGen = (n) => {
    const o = new Float32Array(n);
    let last = 0;
    for (let i = 0; i < n; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      o[i] = Math.max(-1, Math.min(1, last * 3.5));
    }
    return o;
  };
  const whiteGen = (n) => {
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = Math.random() * 2 - 1;
    return o;
  };

  function buildBrown() {
    const src = ctx.createBufferSource();
    src.buffer = loopBuffer(10, brownGen);
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(g);
    g.connect(master);
    src.start();
    return { g, base: 0.9, on: false };
  }

  function buildRain() {
    const rate = ctx.sampleRate;
    noiseShort = ctx.createBuffer(1, Math.floor(rate * 0.08), rate);
    noiseShort.copyToChannel(whiteGen(noiseShort.length), 0);
    const src = ctx.createBufferSource();
    src.buffer = loopBuffer(8, whiteGen);
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 700;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 6500;
    const swell = ctx.createGain();
    swell.gain.value = 1;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.13;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.15;
    lfo.connect(lfoDepth);
    lfoDepth.connect(swell.gain);
    lfo.start();
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(hp);
    hp.connect(lp);
    lp.connect(swell);
    swell.connect(g);
    g.connect(master);
    src.start();
    return { g, base: 0.55, on: false };
  }

  function drip() {
    const L = layers.rain;
    if (!L || !L.on) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = noiseShort;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800 + Math.random() * 3200;
    bp.Q.value = 3;
    const e = ctx.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.exponentialRampToValueAtTime(0.05 + Math.random() * 0.25, t + 0.004);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    s.connect(bp);
    bp.connect(e);
    e.connect(L.g);
    s.start(t);
    s.stop(t + 0.08);
    dropTimer = setTimeout(drip, 60 + Math.random() * 260);
  }

  function setLayer(name, on) {
    if (!ensure()) return false;
    if (!layers[name]) layers[name] = name === 'brown' ? buildBrown() : buildRain();
    const L = layers[name];
    L.on = on;
    L.g.gain.setTargetAtTime(on ? L.base : 0, ctx.currentTime, 0.15);
    if (name === 'rain') {
      clearTimeout(dropTimer);
      if (on) drip();
    }
    return true;
  }

  function setVolume(v) {
    vol = v;
    if (master && ctx) master.gain.setTargetAtTime(v, ctx.currentTime, 0.05);
  }

  function chime() {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime;
    [[880, 0], [1174.66, 0.22], [1760, 0.44]].forEach(([freq, dt]) => {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.22, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.9);
      o.connect(g);
      g.connect(c.destination);
      o.start(t0 + dt);
      o.stop(t0 + dt + 1);
    });
  }

  return { ensure, setLayer, setVolume, chime };
})();

/* ------------------------------- hooks ---------------------------------- */
function useTimer(onLog) {
  const [t, setT] = useLocal('timer', { preset: 35, status: 'idle', endAt: 0, leftMs: 0 });
  const [now, setNow] = useState(Date.now());
  const finished = useRef(false);
  const total = t.preset * 60000;
  const left = t.status === 'running' ? Math.max(0, t.endAt - now) : t.status === 'paused' ? t.leftMs : total;

  useEffect(() => {
    if (t.status !== 'running') return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [t.status]);

  useEffect(() => {
    if (t.status === 'running' && now >= t.endAt && !finished.current) {
      finished.current = true;
      onLog(t.preset);
      audio.chime();
      if (navigator.vibrate) navigator.vibrate([250, 120, 250]);
      setT((p) => ({ ...p, status: 'idle', endAt: 0, leftMs: 0 }));
    }
  }, [now, t, onLog, setT]);

  const start = () => {
    audio.ensure();
    finished.current = false;
    const ms = t.status === 'paused' ? t.leftMs : total;
    setT({ ...t, status: 'running', endAt: Date.now() + ms, leftMs: 0 });
    setNow(Date.now());
  };
  const pause = () => setT({ ...t, status: 'paused', leftMs: Math.max(0, t.endAt - Date.now()), endAt: 0 });
  const reset = () => {
    if (t.status !== 'idle') {
      const mins = Math.floor((total - left) / 60000);
      if (mins >= 1) onLog(mins);
    }
    setT({ ...t, status: 'idle', endAt: 0, leftMs: 0 });
  };
  const setPreset = (p) => {
    if (t.status === 'idle') setT({ ...t, preset: p });
  };
  return { t, left, total, start, pause, reset, setPreset };
}

function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    let cancelled = false;
    const get = async () => {
      try {
        const l = await navigator.wakeLock.request('screen');
        if (cancelled) l.release().catch(() => {});
        else lock = l;
      } catch {
        /* denied or unsupported: ignore */
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible' && !cancelled) get();
    };
    get();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (lock) lock.release().catch(() => {});
    };
  }, [active]);
}

/* ============================== DATA: PLAN ============================== */
const PLAN = [
  { title: 'Arrays and hashing I', blurb: 'Frequency maps, sets, prefix sums', tasks: [
    'Two Sum, Contains Duplicate, Valid Anagram',
    'Group Anagrams and Top K Frequent Elements',
    'Subarray Sum Equals K (prefix sum + HashMap)',
    'Write the HashMap frequency pattern from memory in Java',
  ] },
  { title: 'Arrays and hashing II', blurb: 'In-place tricks and matrices', tasks: [
    'Longest Consecutive Sequence (HashSet)',
    'Product of Array Except Self (no division)',
    'Rotate Array in place (three reversals)',
    'Spiral matrix traversal',
    'Redo one problem from yesterday without notes',
  ] },
  { title: 'Two pointers', blurb: 'Sorted pairs, in-place partitioning', tasks: [
    'Pair sum in a sorted array, then 3Sum (skip duplicates)',
    'Remove Duplicates in place, Move Zeroes',
    'Container With Most Water',
    'Sort Colors (Dutch national flag)',
  ] },
  { title: 'Sliding window', blurb: 'Fixed and variable windows', tasks: [
    'Maximum sum subarray of size K',
    'Longest Substring Without Repeating Characters',
    'Longest Repeating Character Replacement or Max Consecutive Ones III',
    'Minimum Size Subarray Sum',
    'Write down when the window shrinks: while or if?',
  ] },
  { title: 'Binary search', blurb: 'Bounds, rotated arrays, search on answer', tasks: [
    'Classic binary search and lower/upper bound',
    'Search in Rotated Sorted Array',
    'First and Last Position of Element in Sorted Array',
    'Koko Eating Bananas or Capacity to Ship Packages (search on answer)',
    'Sqrt(x) without int overflow',
  ] },
  { title: 'Sorting, heaps and intervals', blurb: 'Comparators and PriorityQueue', tasks: [
    'Merge Intervals',
    'Meeting Rooms II (sort + min-heap)',
    'Kth Largest Element (min-heap of size K)',
    'Sort int[] pairs and objects with comparators',
    'Top K Frequent Words',
  ] },
  { title: 'Recursion and backtracking', blurb: 'Choose, explore, un-choose', tasks: [
    'Subsets and Subsets II (duplicates)',
    'Permutations',
    'Combination Sum',
    'Draw the recursion tree for one problem and state its complexity',
  ] },
  { title: 'Trees', blurb: 'DFS, BFS, BST rules', tasks: [
    'Height, Diameter and Balanced Binary Tree',
    'Level Order and Zigzag traversal (BFS)',
    'Validate BST (use bounds, not just parent)',
    'Lowest Common Ancestor',
    'Path Sum and Maximum Path Sum',
  ] },
  { title: 'Graphs', blurb: 'Adjacency lists, grids, shortest paths', tasks: [
    'Build an adjacency list and run BFS and DFS',
    'Number of Islands and Flood Fill (grid DFS)',
    'Shortest path in an unweighted graph (BFS)',
    'Course Schedule: cycle detection and topological sort',
    'Read the Dijkstra template and trace it on paper',
  ] },
  { title: 'Dynamic programming basics', blurb: '1D, knapsack, sequences', tasks: [
    'Climbing Stairs, House Robber',
    'Coin Change (min coins)',
    '0/1 Knapsack with a 1D array',
    'Longest Increasing Subsequence (n^2, then n log n)',
    'Longest Common Subsequence',
  ] },
  { title: 'Greedy and mixed review', blurb: 'Pick the safe choice, then mix topics', tasks: [
    'Non-overlapping Intervals (sort by end time)',
    'Jump Game I and II',
    '90-minute timed mini-mock: 3 mixed problems',
    'Log every mistake and tag its pattern',
  ] },
  { title: 'Mock drill 1: 3 hours, 3 problems', blurb: 'Exam conditions, Java only', tasks: [
    'Set a 3-hour timer. No notes, no hints',
    'One easy-medium array/string, one medium graph/tree/search, one medium-hard DP/greedy',
    'Use the fast input template from the cheat-sheet',
    'Post-mortem: where did the time go?',
    'Re-solve the problem you did not finish',
  ] },
  { title: 'Mock drill 2 and weak spots', blurb: 'Second full drill, then repair', tasks: [
    'Second 3-hour, 3-problem drill',
    'Fix your top 3 weak patterns with 2 problems each',
    'Re-read the edge-case checklist in the cheat-sheet',
    'Pack ID, admit card, charger. Test your setup and network',
  ] },
  { title: 'Exam day: light warm-up', blurb: 'No new topics', tasks: [
    'Eat, drink water, arrive or log in early',
    'Warm up with 2 easy problems (30 minutes at most)',
    'Skim the cheat-sheet templates once',
    'In the exam: read all problems first, solve the easiest first, submit partial progress early',
  ] },
];

/* ========================== DATA: CHEAT-SHEET =========================== */
const CHEATS = [
  { id: 'hashmap', cat: 'Collections', title: 'HashMap and frequency counts', tags: 'map put get merge getOrDefault computeIfAbsent frequency count entrySet',
    note: 'get/put are O(1) on average. Iteration order is not guaranteed. One null key is allowed.',
    code: j`Map<String, Integer> map = new HashMap<>();
map.put("a", 1);
map.getOrDefault("b", 0);                  // safe read
map.merge("a", 1, Integer::sum);           // frequency count
map.putIfAbsent("z", 9);
map.containsKey("a");  map.remove("a");

// group values under a key (multimap)
Map<Integer, List<Integer>> g = new HashMap<>();
g.computeIfAbsent(u, x -> new ArrayList<>()).add(v);

for (Map.Entry<String, Integer> e : map.entrySet()) {
    String k = e.getKey();
    int v = e.getValue();
}

// lowercase letters only: an array beats a map
int[] freq = new int[26];
for (char c : s.toCharArray()) freq[c - 'a']++;` },
  { id: 'sets', cat: 'Collections', title: 'HashSet, TreeSet, TreeMap', tags: 'set unique duplicate floor ceiling sorted treemap treeset',
    note: 'HashSet is O(1) average. TreeSet/TreeMap are sorted and O(log n) with floor/ceiling queries.',
    code: j`Set<Integer> seen = new HashSet<>();
if (!seen.add(x)) { /* x was a duplicate */ }

TreeMap<Integer, Integer> tm = new TreeMap<>();
tm.floorKey(x);      // greatest key <= x (null if none)
tm.ceilingKey(x);    // smallest key >= x
tm.firstKey();  tm.lastKey();  tm.pollFirstEntry();

TreeSet<Integer> ts = new TreeSet<>();
ts.floor(x);  ts.higher(x);  ts.first();  ts.pollLast();` },
  { id: 'pq', cat: 'Collections', title: 'PriorityQueue (min/max heap, top-K)', tags: 'heap priorityqueue pq min max topk kth largest comparator',
    note: 'offer/poll O(log n), peek O(1), remove(Object) O(n). Iterating a PriorityQueue is NOT sorted order.',
    code: j`PriorityQueue<Integer> minH = new PriorityQueue<>();
PriorityQueue<Integer> maxH = new PriorityQueue<>(Collections.reverseOrder());
PriorityQueue<int[]> pq = new PriorityQueue<>((a, b) -> Integer.compare(a[0], b[0]));
pq.offer(new int[]{dist, node});
int[] top = pq.poll();            // null when empty

// K largest: keep a min-heap of size k
for (int x : nums) {
    minH.offer(x);
    if (minH.size() > k) minH.poll();
}
int kthLargest = minH.peek();` },
  { id: 'deque', cat: 'Collections', title: 'ArrayDeque as stack and queue', tags: 'stack queue deque monotonic next greater push pop',
    note: 'Prefer ArrayDeque over the legacy Stack class. It does not accept null.',
    code: j`Deque<Integer> st = new ArrayDeque<>();
st.push(x);  st.pop();  st.peek();        // stack

Deque<Integer> q = new ArrayDeque<>();
q.offer(x);  q.poll();  q.peek();         // queue
q.offerFirst(x);  q.pollLast();           // both ends

// monotonic stack: next greater element
int[] res = new int[n];
Arrays.fill(res, -1);
for (int i = 0; i < n; i++) {
    while (!st.isEmpty() && a[st.peek()] < a[i]) res[st.pop()] = a[i];
    st.push(i);
}` },
  { id: 'arrays', cat: 'Collections', title: 'Arrays utilities', tags: 'arrays sort fill copy copyOfRange binarySearch deepToString stream',
    note: 'Arrays.sort(int[]) is dual-pivot quicksort. Arrays.sort on objects is stable (TimSort). binarySearch needs a sorted array.',
    code: j`Arrays.sort(a);
Arrays.sort(a, 1, 4);                          // range [1, 4)
Arrays.sort(boxed, Collections.reverseOrder()); // Integer[] only, not int[]
Arrays.sort(iv, (x, y) -> Integer.compare(x[0], y[0]));  // int[][]

Arrays.fill(dp, -1);
for (int[] row : dp2) Arrays.fill(row, -1);    // 2D fill

int[] b = Arrays.copyOf(a, n);
int[] c = Arrays.copyOfRange(a, l, r);         // [l, r)
System.out.println(Arrays.toString(a));
System.out.println(Arrays.deepToString(grid));

int sum = Arrays.stream(a).sum();
int max = Arrays.stream(a).max().getAsInt();
Arrays.equals(a, b);
Arrays.binarySearch(a, key);                   // index, or -(insertionPoint) - 1` },
  { id: 'lists', cat: 'Collections', title: 'ArrayList and Collections', tags: 'list arraylist collections sort reverse remove swap copy result',
    note: 'remove(int) removes by index, remove(Object) by value. Always copy a list before storing it in a result.',
    code: j`List<Integer> list = new ArrayList<>();
list.add(x);  list.add(0, x);           // add(0, x) is O(n)
list.get(i);  list.set(i, v);
list.remove(Integer.valueOf(5));        // by value
list.remove(2);                         // by INDEX

Collections.sort(list);
list.sort(Collections.reverseOrder());
Collections.reverse(list);
Collections.swap(list, i, j);
Collections.max(list);

List<List<Integer>> res = new ArrayList<>();
res.add(new ArrayList<>(cur));          // copy, not the same reference!

int[] arr = list.stream().mapToInt(Integer::intValue).toArray();
List<Integer> fixed = Arrays.asList(1, 2, 3);   // fixed size
List<Integer> imm = List.of(1, 2, 3);           // immutable` },
  { id: 'strings', cat: 'Collections', title: 'String and StringBuilder', tags: 'string stringbuilder chararray split substring anagram character parse',
    note: 'Strings are immutable: s += c inside a loop is O(n^2). Use StringBuilder.',
    code: j`char[] cs = s.toCharArray();
Arrays.sort(cs);
String key = new String(cs);            // anagram key

s.charAt(i);  s.substring(l, r);        // [l, r)
s.indexOf("ab");  s.equals(t);  s.compareTo(t);
s.split("\\s+");  String.join(",", list);

StringBuilder sb = new StringBuilder();
sb.append(c).append(x);
sb.insert(0, c);  sb.reverse();
sb.setLength(sb.length() - 1);          // pop last char
String out = sb.toString();

Character.isDigit(c);  Character.isLetter(c);  c - '0';
Integer.parseInt("42");  String.valueOf(42);  Integer.toBinaryString(5);` },
  { id: 'comparators', cat: 'Collections', title: 'Comparators and Comparable', tags: 'comparator comparable sort thenComparing custom object compareTo',
    note: 'Never write (a, b) -> a - b for large values: the subtraction can overflow. Use Integer.compare.',
    code: j`class P implements Comparable<P> {
    int a, b;
    P(int a, int b) { this.a = a; this.b = b; }
    public int compareTo(P o) {
        return a != o.a ? Integer.compare(a, o.a) : Integer.compare(b, o.b);
    }
}

list.sort(Comparator.comparingInt((P p) -> p.a).thenComparingInt(p -> p.b));
Arrays.sort(pairs, Comparator.comparingInt((int[] x) -> x[0]).thenComparingInt(x -> x[1]));
list.sort(Comparator.comparing(String::length).reversed());` },
  { id: 'streams', cat: 'Collections', title: 'Streams one-liners', tags: 'stream filter map collect groupingBy counting boxed sorted java8',
    note: 'Handy for the Digital Specialist Engineer round. In a speed-critical loop, plain loops are faster.',
    code: j`list.stream().filter(x -> x % 2 == 0).map(x -> x * x).collect(Collectors.toList());

int[] desc = Arrays.stream(a).boxed()
        .sorted(Comparator.reverseOrder())
        .mapToInt(Integer::intValue).toArray();

Map<Character, Long> f = s.chars().mapToObj(c -> (char) c)
        .collect(Collectors.groupingBy(c -> c, Collectors.counting()));

String joined = list.stream().map(String::valueOf).collect(Collectors.joining(","));` },
  { id: 'bs', cat: 'Templates', title: 'Binary search templates', tags: 'binary search lower bound upper bound search on answer mid overflow',
    note: 'Pick one template and stick to it. For "minimum x such that ok(x)", use the third one.',
    code: j`// classic: find target
int lo = 0, hi = n - 1;
while (lo <= hi) {
    int mid = lo + (hi - lo) / 2;
    if (a[mid] == t) return mid;
    if (a[mid] < t) lo = mid + 1; else hi = mid - 1;
}
return -1;

// lower bound: first index with a[i] >= t
int lo = 0, hi = n;
while (lo < hi) {
    int mid = lo + (hi - lo) / 2;
    if (a[mid] >= t) hi = mid; else lo = mid + 1;
}
return lo;

// search on answer: smallest x where ok(x) is true
long lo = 1, hi = 1_000_000_000L;
while (lo < hi) {
    long mid = lo + (hi - lo) / 2;
    if (ok(mid)) hi = mid; else lo = mid + 1;
}
return lo;` },
  { id: 'tp', cat: 'Templates', title: 'Two pointers and sliding window', tags: 'two pointers sliding window longest substring pair sum fixed variable',
    note: 'Variable window: expand right every step, shrink left while the window is invalid.',
    code: j`// sorted pair sum
int l = 0, r = n - 1;
while (l < r) {
    int s = a[l] + a[r];
    if (s == target) return new int[]{l, r};
    if (s < target) l++; else r--;
}

// longest substring without repeating characters
int[] last = new int[128];
Arrays.fill(last, -1);
int best = 0, left = 0;
for (int r = 0; r < s.length(); r++) {
    char c = s.charAt(r);
    if (last[c] >= left) left = last[c] + 1;
    last[c] = r;
    best = Math.max(best, r - left + 1);
}

// fixed window of size k: max sum
int sum = 0, mx = Integer.MIN_VALUE;
for (int i = 0; i < n; i++) {
    sum += a[i];
    if (i >= k) sum -= a[i - k];
    if (i >= k - 1) mx = Math.max(mx, sum);
}` },
  { id: 'prefix', cat: 'Templates', title: 'Prefix sums and subarray sum = K', tags: 'prefix sum subarray hashmap range sum count',
    note: 'Range sum [l, r] = pre[r + 1] - pre[l]. Seed the map with {0: 1}.',
    code: j`int[] pre = new int[n + 1];
for (int i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];

// count subarrays with sum == k (works with negatives)
Map<Integer, Integer> cnt = new HashMap<>();
cnt.put(0, 1);
int sum = 0, ans = 0;
for (int x : a) {
    sum += x;
    ans += cnt.getOrDefault(sum - k, 0);
    cnt.merge(sum, 1, Integer::sum);
}` },
  { id: 'tree', cat: 'Templates', title: 'Binary tree: height and level order', tags: 'tree binary bfs dfs level order height recursion node',
    note: 'DFS recursion uses O(h) stack. A skewed tree has h = n.',
    code: j`class TreeNode {
    int val; TreeNode left, right;
    TreeNode(int v) { val = v; }
}

int height(TreeNode n) {
    return n == null ? 0 : 1 + Math.max(height(n.left), height(n.right));
}

List<List<Integer>> levelOrder(TreeNode root) {
    List<List<Integer>> res = new ArrayList<>();
    if (root == null) return res;
    Deque<TreeNode> q = new ArrayDeque<>();
    q.offer(root);
    while (!q.isEmpty()) {
        int sz = q.size();
        List<Integer> level = new ArrayList<>();
        for (int i = 0; i < sz; i++) {
            TreeNode cur = q.poll();
            level.add(cur.val);
            if (cur.left != null) q.offer(cur.left);
            if (cur.right != null) q.offer(cur.right);
        }
        res.add(level);
    }
    return res;
}` },
  { id: 'graph', cat: 'Templates', title: 'Graph: adjacency list, DFS, BFS, grid', tags: 'graph adjacency list dfs bfs grid islands shortest path directions',
    note: 'BFS gives shortest paths only when every edge has the same weight. Check 0-indexed vs 1-indexed input.',
    code: j`List<List<Integer>> g = new ArrayList<>();
for (int i = 0; i < n; i++) g.add(new ArrayList<>());
for (int[] e : edges) {
    g.get(e[0]).add(e[1]);
    g.get(e[1]).add(e[0]);              // remove this line if directed
}

boolean[] vis = new boolean[n];
void dfs(int u) {
    vis[u] = true;
    for (int v : g.get(u)) if (!vis[v]) dfs(v);
}

// BFS shortest path from s
int[] dist = new int[n];
Arrays.fill(dist, -1);
Deque<Integer> q = new ArrayDeque<>();
dist[s] = 0;  q.offer(s);
while (!q.isEmpty()) {
    int u = q.poll();
    for (int v : g.get(u))
        if (dist[v] == -1) { dist[v] = dist[u] + 1; q.offer(v); }
}

// grid neighbours
int[] dr = {1, -1, 0, 0}, dc = {0, 0, 1, -1};
for (int d = 0; d < 4; d++) {
    int nr = r + dr[d], nc = c + dc[d];
    if (nr < 0 || nc < 0 || nr >= R || nc >= C) continue;
    // use (nr, nc)
}` },
  { id: 'dijkstra', cat: 'Templates', title: 'Dijkstra with PriorityQueue', tags: 'dijkstra shortest path weighted graph heap priorityqueue',
    note: 'Non-negative weights only. adj.get(u) holds int[]{v, weight}. O((V + E) log V).',
    code: j`long[] dist = new long[n];
Arrays.fill(dist, Long.MAX_VALUE);
PriorityQueue<long[]> pq = new PriorityQueue<>((a, b) -> Long.compare(a[0], b[0]));
dist[src] = 0;
pq.offer(new long[]{0, src});
while (!pq.isEmpty()) {
    long[] cur = pq.poll();
    int u = (int) cur[1];
    if (cur[0] > dist[u]) continue;          // stale entry
    for (int[] e : adj.get(u)) {             // e = {v, w}
        if (dist[u] + e[1] < dist[e[0]]) {
            dist[e[0]] = dist[u] + e[1];
            pq.offer(new long[]{dist[e[0]], e[0]});
        }
    }
}` },
  { id: 'uf', cat: 'Templates', title: 'Union-Find (DSU)', tags: 'union find dsu disjoint set components cycle path compression',
    note: 'Near O(1) per operation with path compression and union by rank.',
    code: j`int[] parent = new int[n], rank = new int[n];
for (int i = 0; i < n; i++) parent[i] = i;

int find(int x) {
    return parent[x] == x ? x : (parent[x] = find(parent[x]));
}

boolean union(int a, int b) {
    int ra = find(a), rb = find(b);
    if (ra == rb) return false;              // already connected
    if (rank[ra] < rank[rb]) { int t = ra; ra = rb; rb = t; }
    parent[rb] = ra;
    if (rank[ra] == rank[rb]) rank[ra]++;
    return true;
}` },
  { id: 'backtrack', cat: 'Templates', title: 'Backtracking: subsets and duplicates', tags: 'backtracking recursion subsets permutations combinations choose explore',
    note: 'Time is usually O(2^n * n) for subsets and O(n! * n) for permutations.',
    code: j`void backtrack(int start, List<Integer> cur, int[] a, List<List<Integer>> res) {
    res.add(new ArrayList<>(cur));           // record a subset
    for (int i = start; i < a.length; i++) {
        if (i > start && a[i] == a[i - 1]) continue;   // skip dups (sort a first)
        cur.add(a[i]);
        backtrack(i + 1, cur, a, res);
        cur.remove(cur.size() - 1);          // undo the choice
    }
}` },
  { id: 'dp', cat: 'Templates', title: 'DP patterns: 1D, knapsack, coins, LCS, LIS', tags: 'dp dynamic programming knapsack coin change lcs lis house robber',
    note: '0/1 knapsack loops capacity downward. Unbounded (coins) loops upward. LIS below is the O(n log n) version.',
    code: j`// 1D: house robber
int[] dp = new int[n + 1];
dp[1] = a[0];
for (int i = 2; i <= n; i++) dp[i] = Math.max(dp[i - 1], dp[i - 2] + a[i - 1]);

// 0/1 knapsack
int[] dp = new int[W + 1];
for (int i = 0; i < n; i++)
    for (int w = W; w >= wt[i]; w--)
        dp[w] = Math.max(dp[w], dp[w - wt[i]] + val[i]);

// coin change: minimum coins
int[] dp = new int[amt + 1];
Arrays.fill(dp, Integer.MAX_VALUE);
dp[0] = 0;
for (int x = 1; x <= amt; x++)
    for (int c : coins)
        if (c <= x && dp[x - c] != Integer.MAX_VALUE)
            dp[x] = Math.min(dp[x], dp[x - c] + 1);

// LCS
int[][] dp = new int[m + 1][n + 1];
for (int i = 1; i <= m; i++)
    for (int j = 1; j <= n; j++)
        dp[i][j] = s.charAt(i - 1) == t.charAt(j - 1)
                ? dp[i - 1][j - 1] + 1
                : Math.max(dp[i - 1][j], dp[i][j - 1]);

// LIS length in O(n log n)
int[] tails = new int[n];
int len = 0;
for (int x : a) {
    int i = Arrays.binarySearch(tails, 0, len, x);
    if (i < 0) i = -(i + 1);
    tails[i] = x;
    if (i == len) len++;
}` },
  { id: 'greedy', cat: 'Templates', title: 'Greedy: intervals', tags: 'greedy intervals merge activity selection non overlapping sort end time',
    note: 'Merge: sort by start. Max non-overlapping: sort by end.',
    code: j`// merge intervals
Arrays.sort(iv, (a, b) -> Integer.compare(a[0], b[0]));
List<int[]> out = new ArrayList<>();
for (int[] x : iv) {
    if (out.isEmpty() || out.get(out.size() - 1)[1] < x[0]) out.add(x);
    else out.get(out.size() - 1)[1] = Math.max(out.get(out.size() - 1)[1], x[1]);
}
return out.toArray(new int[0][]);

// max number of non-overlapping intervals
Arrays.sort(iv, (a, b) -> Integer.compare(a[1], b[1]));
int count = 0, end = Integer.MIN_VALUE;
for (int[] x : iv) if (x[0] >= end) { count++; end = x[1]; }` },
  { id: 'fastio', cat: 'Reference', title: 'Fast input and output', tags: 'input output scanner bufferedreader stringtokenizer fast io main class',
    note: 'Scanner is fine for small inputs but slow for 10^5+ numbers. Check which class name the platform expects (Main or Solution).',
    code: j`import java.io.*;
import java.util.*;

public class Main {
    public static void main(String[] args) throws IOException {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        int n = Integer.parseInt(br.readLine().trim());
        StringTokenizer st = new StringTokenizer(br.readLine());
        int[] a = new int[n];
        for (int i = 0; i < n; i++) a[i] = Integer.parseInt(st.nextToken());

        StringBuilder out = new StringBuilder();
        out.append(solve(a)).append('\n');
        System.out.print(out);
    }
}` },
  { id: 'math', cat: 'Reference', title: 'Math, modulo and primes', tags: 'math gcd modulo mod power prime sieve floorMod 1e9+7',
    note: 'Use long before multiplying two ints. Reduce modulo after every multiplication.',
    code: j`int gcd(int a, int b) { return b == 0 ? a : gcd(b, a % b); }

final int MOD = 1_000_000_007;
long power(long b, long e, long mod) {
    long r = 1;
    b %= mod;
    while (e > 0) {
        if ((e & 1) == 1) r = r * b % mod;
        b = b * b % mod;
        e >>= 1;
    }
    return r;
}

Math.floorMod(-7, 3);                 // 2   (plain -7 % 3 is -1)
int safe = (a % MOD + MOD) % MOD;     // non-negative modulo

boolean[] comp = new boolean[n + 1];  // sieve
for (int i = 2; (long) i * i <= n; i++)
    if (!comp[i]) for (int k = i * i; k <= n; k += i) comp[k] = true;` },
  { id: 'bits', cat: 'Reference', title: 'Bit tricks', tags: 'bit bitwise xor power of two set bits mask shift',
    note: 'Use 1L << i when i can reach 31 or more.',
    code: j`(n & 1) == 1             // odd
n & (n - 1)              // clears the lowest set bit
(n & (n - 1)) == 0       // power of two (when n > 0)
n & -n                   // isolates the lowest set bit
Integer.bitCount(n);     // number of 1 bits
a ^ a == 0               // XOR cancels pairs: find the single number
1 << i;   1L << i;       // set bit i (use the long form for big i)` },
  { id: 'complexity', cat: 'Reference', title: 'Complexity cheat table', tags: 'complexity big o time space constraints n 1e5 collections operations',
    note: 'Rule of thumb: about 10^8 simple operations per second.',
    code: j`ArrayList get / add(end)          O(1) / O(1) amortized
ArrayList add(0) / remove(i)      O(n)
LinkedList get(i)                 O(n)
HashMap / HashSet get, put        O(1) average
TreeMap / TreeSet operations      O(log n)
PriorityQueue offer / poll        O(log n)
PriorityQueue peek                O(1)
PriorityQueue remove(Object)      O(n)
ArrayDeque push / pop / offer     O(1)
Arrays.sort, Collections.sort     O(n log n)
String += in a loop               O(n^2)
StringBuilder append              O(1) amortized
Binary search                     O(log n)
BFS / DFS                         O(V + E)
Dijkstra with heap                O((V + E) log V)
Union-Find                        ~O(1) per op

Constraint -> target
n <= 20       O(2^n) or O(n!)
n <= 1,000    O(n^2)
n <= 10^5     O(n log n)
n <= 10^6     O(n)
n up to 10^9  O(log n) or O(1)` },
  { id: 'edge', cat: 'Reference', title: 'Edge-case checklist', tags: 'edge cases overflow empty null duplicates off by one integer cache negative modulo bugs',
    note: 'Run this list against your solution before you submit.',
    code: j`[ ] Empty input, n = 1, all elements equal
[ ] int overflow in sums and products -> use long
[ ] Midpoint: lo + (hi - lo) / 2, not (lo + hi) / 2
[ ] Math.abs(Integer.MIN_VALUE) is still negative
[ ] Integer == Integer compares references above 127: use equals
[ ] Negative numbers: -7 % 3 == -1, -7 / 2 == -3
[ ] Comparator subtraction can overflow: use Integer.compare
[ ] substring(l, r) excludes r. Binary search bounds off by one
[ ] Removing from a list while iterating: ConcurrentModificationException
[ ] Save new ArrayList<>(cur) in backtracking, never cur itself
[ ] Arrays.asList(int[]) is a List<int[]> of size 1
[ ] Duplicates: sort + skip, or use a Set
[ ] Graphs: disconnected parts, self loops, 0 vs 1 indexed nodes
[ ] Output format: exact spaces/newlines, StringBuilder for big output
[ ] Nested loops over 10^5 elements will time out` },
];

/* =========================== DATA: QUICK DRILL ========================== */
// cat: complexity (45s), java (45s), dryrun (75s). a = index of the right option.
const DRILLS = [
  { id: 'c1', cat: 'complexity', q: 'What is the time complexity?', code: j`for (int i = 0; i < n; i++)
    for (int j = 0; j < n; j++)
        sum += i * j;`, options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(2^n)'], a: 2,
    why: 'The inner loop runs n times for each of the n outer iterations: n * n.' },
  { id: 'c2', cat: 'complexity', q: 'What is the time complexity?', code: j`for (int i = 0; i < n; i++)
    for (int j = i; j < n; j++)
        work();`, options: ['O(n)', 'O(n^2)', 'O(n log n)', 'O(n^3)'], a: 1,
    why: 'n + (n-1) + ... + 1 = n(n+1)/2, which is still O(n^2).' },
  { id: 'c3', cat: 'complexity', q: 'What is the time complexity?', code: j`while (n > 1) {
    n /= 2;
}`, options: ['O(n)', 'O(sqrt n)', 'O(log n)', 'O(1)'], a: 2,
    why: 'n is halved every step, so it takes about log2(n) steps.' },
  { id: 'c4', cat: 'complexity', q: 'What is the time complexity?', code: j`for (int i = 1; i < n; i *= 2)
    for (int j = 0; j < n; j++)
        work();`, options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(log n)'], a: 1,
    why: 'The outer loop doubles i (log n rounds) and the inner loop costs n each round.' },
  { id: 'c5', cat: 'complexity', q: 'Average time of HashMap.get(key) with a good hashCode?', options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'], a: 0,
    why: 'Hashing jumps straight to a bucket that holds only a few entries on average.' },
  { id: 'c6', cat: 'complexity', q: 'You call PriorityQueue.offer() for n elements one by one. Total time?', options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(log n)'], a: 1,
    why: 'Each offer is O(log n) and you do it n times.' },
  { id: 'c7', cat: 'complexity', q: 'Find the K largest of n numbers with a min-heap of size K. Time?', options: ['O(n log n)', 'O(n log k)', 'O(n * k)', 'O(k log n)'], a: 1,
    why: 'Every element does one offer and at most one poll on a heap of size k: O(log k) each.' },
  { id: 'c8', cat: 'complexity', q: 'Naive recursive fib(n) = fib(n-1) + fib(n-2). Time?', options: ['O(n)', 'O(n^2)', 'O(2^n)', 'O(log n)'], a: 2,
    why: 'Each call makes two more calls and the tree is about n levels deep, so growth is exponential (about 1.6^n, bounded by 2^n). Memoization makes it O(n).' },
  { id: 'c9', cat: 'complexity', q: 'Binary search on an answer in [1, 10^9]; each feasibility check costs O(n). Total?', options: ['O(n)', 'O(n log M), M = 10^9', 'O(n^2)', 'O(log M)'], a: 1,
    why: 'About log2(10^9) = 30 rounds, each running an O(n) check.' },
  { id: 'c10', cat: 'complexity', q: 'A sliding window where every element enters and leaves the window at most once. Time?', options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(k)'], a: 0,
    why: 'Both pointers only move forward, so total pointer moves are at most 2n.' },
  { id: 'c11', cat: 'complexity', q: 'Calling list.add(0, x) on an ArrayList n times costs?', options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(1)'], a: 2,
    why: 'Each insert at index 0 shifts every existing element: 1 + 2 + ... + n.' },
  { id: 'c12', cat: 'complexity', q: 'Extra space used by recursive DFS on a skewed tree with n nodes?', options: ['O(1)', 'O(log n)', 'O(n)', 'O(n^2)'], a: 2,
    why: 'The call stack grows as deep as the tree height, which is n for a skewed tree.' },

  { id: 'r1', cat: 'dryrun', q: 'What does this print?', code: j`int[] a = {1, 2, 3, 4, 5};
int l = 0, r = 4, s = 0;
while (l < r) { s += a[l] * a[r]; l++; r--; }
System.out.println(s);`, options: ['13', '15', '22', '35'], a: 0,
    why: '1*5 + 2*4 = 13. Then l == r == 2 and the loop stops.' },
  { id: 'r2', cat: 'dryrun', q: 'What does this print?', code: j`Integer a = 127, b = 127, c = 128, d = 128;
System.out.println((a == b) + " " + (c == d));`, options: ['true true', 'true false', 'false false', 'false true'], a: 1,
    why: 'Integer caches -128..127, so 127 is the same object. 128 creates two objects and == compares references. Use equals().' },
  { id: 'r3', cat: 'dryrun', q: 'What does this print?', code: j`int[] arr = {1, 3, 3, 5, 7};
int target = 3, lo = 0, hi = arr.length;
while (lo < hi) {
    int mid = (lo + hi) / 2;
    if (arr[mid] < target) lo = mid + 1; else hi = mid;
}
System.out.println(lo);`, options: ['0', '1', '2', '3'], a: 1,
    why: 'This is lower bound: the first index with arr[i] >= 3. That is index 1.' },
  { id: 'r4', cat: 'dryrun', q: 'What is x after this runs?', code: j`int x = 5;
x = x++ + ++x;`, options: ['10', '11', '12', '13'], a: 2,
    why: 'x++ yields 5 (x becomes 6), ++x makes x 7 and yields 7. 5 + 7 = 12, assigned to x.' },
  { id: 'r5', cat: 'dryrun', q: 'What does this print?', code: j`Map<String, Integer> m = new HashMap<>();
for (String s : new String[]{"a", "b", "a", "c", "a"})
    m.merge(s, 1, Integer::sum);
System.out.println(m.get("a") + m.size());`, options: ['4', '5', '6', '7'], a: 2,
    why: 'm.get("a") is 3 and the map has 3 keys. Integer + int adds numerically: 3 + 3 = 6.' },
  { id: 'r6', cat: 'dryrun', q: 'What does this print?', code: j`PriorityQueue<Integer> pq = new PriorityQueue<>(Collections.reverseOrder());
pq.add(4); pq.add(1); pq.add(9); pq.add(3);
pq.poll(); pq.poll();
System.out.println(pq.peek());`, options: ['1', '3', '4', '9'], a: 1,
    why: 'Max-heap: the two polls remove 9 and 4. The largest left is 3.' },
  { id: 'r7', cat: 'dryrun', q: 'What does this print?', code: j`int[] a = {2, 1, 5, 1, 3, 2};
int k = 3, sum = 0, best = 0;
for (int i = 0; i < a.length; i++) {
    sum += a[i];
    if (i >= k) sum -= a[i - k];
    if (i >= k - 1) best = Math.max(best, sum);
}
System.out.println(best);`, options: ['8', '9', '10', '12'], a: 1,
    why: 'Window sums are 8, 7, 9, 6. The maximum is 9 (window 5, 1, 3).' },
  { id: 'r8', cat: 'dryrun', q: 'What does this print?', code: j`String s = "abc";
s.concat("d");
s += "e";
System.out.println(s);`, options: ['abcd', 'abce', 'abcde', 'abc'], a: 1,
    why: 'Strings are immutable. concat returns a new string that was thrown away. Only += "e" was assigned back.' },
  { id: 'r9', cat: 'dryrun', q: 'What does f(5) return?', code: j`static int f(int n) {
    if (n <= 1) return 1;
    return f(n - 1) + f(n - 2);
}`, options: ['5', '8', '13', '21'], a: 1,
    why: 'f(0)=1, f(1)=1, f(2)=2, f(3)=3, f(4)=5, f(5)=8.' },
  { id: 'r10', cat: 'dryrun', q: 'What does this print?', code: j`int count = 0;
for (int i = 0; i < 3; i++) {
    for (int j = 0; j < 3; j++) {
        if (j == i) continue;
        if (j > i) break;
        count++;
    }
}
System.out.println(count);`, options: ['1', '2', '3', '4'], a: 2,
    why: 'i=0: nothing counted (j=0 skipped, j=1 breaks). i=1: j=0 counts (1). i=2: j=0 and j=1 count (2 more). Total 3.' },

  { id: 'j1', cat: 'java', q: 'Best structure to keep the K largest values from a stream?', options: ['Min-heap of size K', 'ArrayList re-sorted on every insert', 'HashSet', 'Stack'], a: 0,
    why: 'The heap root is the smallest of the K kept values, so a new value only has to beat the root. Each update costs O(log k).' },
  { id: 'j2', cat: 'java', q: 'Which midpoint is safe from int overflow?', options: ['(lo + hi) / 2', 'lo + (hi - lo) / 2', '(lo + hi) >> 2', 'hi - lo / 2'], a: 1,
    why: 'hi - lo never overflows for valid indexes, while lo + hi can exceed Integer.MAX_VALUE.' },
  { id: 'j3', cat: 'java', q: 'Which comparator sorts int[][] intervals by start with no overflow risk?', options: ['(a, b) -> a[0] - b[0]', '(a, b) -> Integer.compare(a[0], b[0])', '(a, b) -> a[0] > b[0]', '(a, b) -> b[0] - a[0]'], a: 1,
    why: 'Subtraction can overflow for large or negative values. A boolean lambda does not compile. Integer.compare is safe.' },
  { id: 'j4', cat: 'java', q: 'What is Integer.MAX_VALUE + 1?', options: ['2147483648', '-2147483648', '0', 'It throws ArithmeticException'], a: 1,
    why: 'int arithmetic wraps around silently to Integer.MIN_VALUE. Use long when sums can get big.' },
  { id: 'j5', cat: 'java', q: 'What does Math.abs(Integer.MIN_VALUE) return?', options: ['2147483648', 'Integer.MIN_VALUE (still negative)', '0', 'It throws an exception'], a: 1,
    why: '+2147483648 does not fit in an int, so the result overflows back to MIN_VALUE.' },
  { id: 'j6', cat: 'java', q: 'What is -7 % 3 in Java?', options: ['1', '2', '-1', '-2'], a: 2,
    why: 'The sign of % follows the dividend. Math.floorMod(-7, 3) gives 2.' },
  { id: 'j7', cat: 'java', q: 'Which class should you use as a stack in modern Java?', options: ['Stack', 'ArrayDeque', 'Vector', 'LinkedHashSet'], a: 1,
    why: 'Stack is a legacy, synchronized class. ArrayDeque push/pop/peek is faster and recommended.' },
  { id: 'j8', cat: 'java', q: 'Which algorithm finds the shortest path in an unweighted graph?', options: ['DFS', 'BFS', 'Union-Find', 'Topological sort'], a: 1,
    why: 'BFS explores in order of distance from the source, so the first time it reaches a node is the shortest.' },
  { id: 'j9', cat: 'java', q: 'A topological order exists only if the directed graph is:', options: ['Connected', 'A tree', 'Acyclic (a DAG)', 'Bipartite'], a: 2,
    why: 'A cycle makes it impossible to place every node before the nodes it depends on.' },
  { id: 'j10', cat: 'java', q: 'for (String s : list) { if (s.isEmpty()) list.remove(s); } usually throws:', options: ['NullPointerException', 'ConcurrentModificationException', 'IndexOutOfBoundsException', 'Nothing'], a: 1,
    why: 'Structurally modifying a list inside a for-each breaks the iterator. Use Iterator.remove() or list.removeIf(...).' },
  { id: 'j11', cat: 'java', q: "What does System.out.println('a' + 1) print?", options: ['a1', 'b', '98', '97'], a: 2,
    why: "char + int is numeric addition: 'a' is 97, so the result is the int 98. Use (char) ('a' + 1) to get 'b'." },
  { id: 'j12', cat: 'java', q: 'When is dynamic programming the right tool?', options: ['Overlapping subproblems with optimal substructure', 'Whenever the input is sorted', 'Only for graph problems', 'Only when n <= 10'], a: 0,
    why: 'DP stores answers to repeated subproblems so each is solved once, and builds the final answer from them.' },
  { id: 'j13', cat: 'java', q: 'What does Arrays.asList(new int[]{1, 2, 3}).size() return?', options: ['3', '1', 'Compile error', '0'], a: 1,
    why: 'Generics cannot hold primitives, so you get a List<int[]> with one element. Use Integer[] to get 3.' },
];

/* ============================== UI PIECES =============================== */
const Icon = ({ children, className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    {children}
  </svg>
);
const IFocus = (p) => <Icon {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /></Icon>;
const IPlan = (p) => <Icon {...p}><path d="M9 6h11M9 12h11M9 18h11" /><path d="M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17" /></Icon>;
const ICode = (p) => <Icon {...p}><path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14" /></Icon>;
const IBolt = (p) => <Icon {...p}><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></Icon>;
const IFlame = (p) => <Icon {...p}><path d="M12 2c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 .5 1.5 1.5 2 2 2 0-3-1-5 1-8z" /></Icon>;
const ICopy = (p) => <Icon {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></Icon>;
const ICheck = (p) => <Icon {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Icon>;
const IBunk = (p) => (
  <svg viewBox="0 0 32 32" className={p.className || 'h-6 w-6'} aria-hidden="true">
    <rect x="5" y="5" width="3" height="22" rx="1.5" fill="#78716c" />
    <rect x="24" y="5" width="3" height="22" rx="1.5" fill="#78716c" />
    <rect x="5" y="9" width="22" height="4" rx="2" fill="#f59e0b" />
    <rect x="5" y="19" width="22" height="4" rx="2" fill="#57534e" />
  </svg>
);

function SectionTitle({ title, hint }) {
  return (
    <div className="mb-4">
      <h2 className="font-display text-2xl text-stone-100">{title}</h2>
      {hint && <p className="mt-1 text-sm text-stone-400">{hint}</p>}
    </div>
  );
}

/* ================================ FOCUS ================================= */
function Countdown({ todayIdx, goPlan }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const diff = Math.max(0, EXAM.getTime() - now);
  const d = Math.floor(diff / MS_DAY);
  const h = Math.floor((diff % MS_DAY) / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const over = diff === 0;
  const day = todayIdx >= 0 && todayIdx < DAYS ? PLAN[todayIdx] : null;

  return (
    <section className="slats card sm:p-6" aria-label="Countdown to the exam">
      <p className="text-sm text-stone-400">{over ? 'Exam day is here. Trust your prep.' : 'Until Jan 10, 2027'}</p>
      <div className="mt-2 flex items-end gap-6" role="timer" aria-live="off">
        <div>
          <span className="font-display text-7xl leading-none text-amber-500 tabular-nums sm:text-8xl">{d}</span>
          <span className="ml-2 text-sm text-stone-400">days</span>
        </div>
        <div>
          <span className="font-display text-4xl leading-none text-stone-100 tabular-nums">{pad(h)}</span>
          <span className="ml-1 text-sm text-stone-400">hrs</span>
        </div>
        <div>
          <span className="font-display text-4xl leading-none text-stone-100 tabular-nums">{pad(m)}</span>
          <span className="ml-1 text-sm text-stone-400">min</span>
        </div>
      </div>
      <div className="mt-5">
        {day ? (
          <button onClick={goPlan} className="rounded-lg border border-bunk-line bg-bunk-bg/70 px-3 py-2 text-left text-sm text-stone-200 hover:border-amber-500/60">
            Today, day {todayIdx + 1} of {DAYS}: <span className="text-amber-500">{day.title}</span>
          </button>
        ) : (
          <p className="text-sm text-stone-400">
            {todayIdx < 0 ? `Your 14-day plan starts on ${fmtDay(planDate(0))}. Warm up with a drill today.` : 'The 14-day plan is finished. Keep drilling and stay sharp.'}
          </p>
        )}
      </div>
    </section>
  );
}

function GoalCard({ goal, setGoal }) {
  return (
    <label className="card block">
      <span className="text-sm text-stone-400">Micro-goal for this session</span>
      <input
        value={goal}
        onChange={(e) => setGoal(e.target.value.slice(0, 90))}
        maxLength={90}
        placeholder="One line, e.g. solve 2 sliding window problems"
        className="mt-2 w-full border-b border-bunk-line bg-transparent py-2 text-lg text-stone-100 placeholder:text-stone-600 focus:border-amber-500 focus:outline-none"
      />
    </label>
  );
}

function TimerCard({ timer, loggedToday, wake, setWake }) {
  const { t, left, total, start, pause, reset, setPreset } = timer;
  const pct = Math.min(100, Math.max(0, 100 * (1 - left / total)));
  const idle = t.status === 'idle';
  return (
    <section className="card" aria-label="Pomodoro timer">
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-bunk-line p-1" role="radiogroup" aria-label="Session length">
          {PRESETS.map((p) => (
            <button
              key={p}
              role="radio"
              aria-checked={t.preset === p}
              disabled={!idle}
              onClick={() => setPreset(p)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${t.preset === p ? 'bg-amber-500 text-bunk-bg' : 'text-stone-300 hover:text-amber-400'} ${!idle ? 'cursor-not-allowed opacity-60' : ''}`}
            >
              {p} min
            </button>
          ))}
        </div>
        <p className="text-sm text-stone-400">Today: {fmtMin(loggedToday)}</p>
      </div>

      <p className="mt-6 text-center font-display text-7xl tabular-nums text-stone-100 sm:text-8xl" aria-live="off">{mmss(left)}</p>
      <div className="mx-auto mt-4 h-1.5 max-w-sm overflow-hidden rounded-full bg-bunk-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Session progress">
        <div className="h-full rounded-full bg-amber-500" style={{ width: `${pct}%` }} />
      </div>

      <div className="mt-6 flex justify-center gap-3">
        {t.status === 'running' ? (
          <button onClick={pause} className="btn-primary min-w-[9rem]">Pause</button>
        ) : (
          <button onClick={start} className="btn-primary min-w-[9rem]">{t.status === 'paused' ? 'Resume' : 'Start focus'}</button>
        )}
        <button onClick={reset} disabled={idle} className="btn-ghost disabled:cursor-not-allowed disabled:opacity-40">Reset</button>
      </div>

      <label className="mt-5 flex items-center justify-center gap-2 text-sm text-stone-400">
        <input type="checkbox" checked={wake} onChange={(e) => setWake(e.target.checked)} className="h-4 w-4 accent-amber-500" />
        Keep the screen on while the timer runs
      </label>
    </section>
  );
}

function SoundCard() {
  const [vol, setVol] = useLocal('volume', 0.5);
  const [on, setOn] = useState({ brown: false, rain: false });
  const [unsupported, setUnsupported] = useState(false);
  useEffect(() => { audio.setVolume(vol); }, [vol]);

  const toggle = (name) => {
    const next = !on[name];
    if (audio.setLayer(name, next)) setOn((p) => ({ ...p, [name]: next }));
    else setUnsupported(true);
  };
  const renderSwitch = (name, label, hint) => (
    <button
      key={name}
      role="switch"
      aria-checked={on[name]}
      onClick={() => toggle(name)}
      className={`flex flex-1 items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left ${on[name] ? 'border-amber-500 bg-amber-500/10' : 'border-bunk-line hover:border-amber-500/50'}`}
    >
      <span>
        <span className="block font-medium text-stone-100">{label}</span>
        <span className="block text-xs text-stone-400">{hint}</span>
      </span>
      <span className={`relative h-6 w-11 shrink-0 rounded-full ${on[name] ? 'bg-amber-500' : 'bg-bunk-line'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-bunk-bg transition-transform ${on[name] ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
      </span>
    </button>
  );
  return (
    <section className="card" aria-label="Ambient sound">
      <h3 className="font-display text-xl text-stone-100">Ambient sound</h3>
      <p className="mt-1 text-sm text-stone-400">Generated on your device. Works offline.</p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        {renderSwitch('brown', 'Brown noise', 'Deep, steady rumble')}
        {renderSwitch('rain', 'Soft rain', 'Gentle rain with drops')}
      </div>
      <label className="mt-4 flex items-center gap-3 text-sm text-stone-400">
        <span className="w-16">Volume</span>
        <input type="range" min="0" max="1" step="0.01" value={vol} onChange={(e) => setVol(parseFloat(e.target.value))} className="h-2 w-full" aria-label="Volume" />
        <span className="w-10 text-right tabular-nums">{Math.round(vol * 100)}%</span>
      </label>
      {unsupported && <p className="mt-3 text-sm text-rose-300">This browser does not support Web Audio. Try Chrome, Safari or Firefox.</p>}
    </section>
  );
}

function Focus({ timer, loggedToday, goal, setGoal, wake, setWake, todayIdx, goPlan }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="md:col-span-2"><Countdown todayIdx={todayIdx} goPlan={goPlan} /></div>
      <div className="md:col-span-2"><GoalCard goal={goal} setGoal={setGoal} /></div>
      <TimerCard timer={timer} loggedToday={loggedToday} wake={wake} setWake={setWake} />
      <SoundCard />
    </div>
  );
}

/* ================================= PLAN ================================= */
function Plan({ done, setDone, todayIdx }) {
  const [open, setOpen] = useState(() => Math.min(Math.max(todayIdx, 0), DAYS - 1));
  const [confirmReset, setConfirmReset] = useState(false);
  const total = PLAN.reduce((n, d) => n + d.tasks.length, 0);
  const count = PLAN.reduce((n, d, di) => n + d.tasks.filter((_, ti) => done[`${di}-${ti}`]).length, 0);
  const pct = Math.round((100 * count) / total);
  const toggle = (id) => setDone((p) => ({ ...p, [id]: !p[id] }));

  return (
    <div>
      <SectionTitle title="14-day plan" hint="Dec 28 to Jan 10. Tick tasks as you finish them." />
      <div className="card mb-4">
        <div className="flex items-end justify-between">
          <p className="font-display text-4xl text-amber-500 tabular-nums">{pct}%</p>
          <p className="text-sm text-stone-400">{count} of {total} tasks done</p>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-bunk-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Overall plan progress">
          <div className="h-full rounded-full bg-amber-500" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <ol className="space-y-3">
        {PLAN.map((day, di) => {
          const dDone = day.tasks.filter((_, ti) => done[`${di}-${ti}`]).length;
          const full = dDone === day.tasks.length;
          const isOpen = open === di;
          const isToday = di === todayIdx;
          return (
            <li key={day.title} className={`rounded-2xl border bg-bunk-card ${isToday ? 'border-amber-500/70' : 'border-bunk-line'}`}>
              <button onClick={() => setOpen(isOpen ? -1 : di)} aria-expanded={isOpen} className="flex w-full items-center gap-3 p-4 text-left">
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-display text-lg ${full ? 'bg-amber-500 text-bunk-bg' : 'bg-bunk-raised text-stone-300'}`}>
                  {full ? <ICheck className="h-5 w-5" /> : di + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-stone-100">{day.title}</span>
                  <span className="block truncate text-sm text-stone-400">
                    {fmtWeekday(planDate(di))}, {fmtDay(planDate(di))}{isToday ? ' (today)' : ''} · {day.blurb}
                  </span>
                </span>
                <span className="text-sm tabular-nums text-stone-400">{dDone}/{day.tasks.length}</span>
              </button>
              {isOpen && (
                <ul className="space-y-1 border-t border-bunk-line px-4 pb-3 pt-2">
                  {day.tasks.map((task, ti) => {
                    const id = `${di}-${ti}`;
                    return (
                      <li key={id}>
                        <label className="flex cursor-pointer items-start gap-3 rounded-lg py-2">
                          <input type="checkbox" checked={!!done[id]} onChange={() => toggle(id)} className="peer sr-only" />
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-stone-500 text-transparent peer-checked:border-amber-500 peer-checked:bg-amber-500 peer-checked:text-bunk-bg peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-amber-500">
                            <ICheck className="h-3.5 w-3.5" />
                          </span>
                          <span className={`text-sm leading-6 ${done[id] ? 'text-stone-500 line-through' : 'text-stone-200'}`}>{task}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ol>

      <div className="mt-6 text-center">
        {confirmReset ? (
          <span className="inline-flex items-center gap-3 text-sm text-stone-300">
            Clear all ticks?
            <button className="btn-ghost !px-3 !py-1.5" onClick={() => { setDone({}); setConfirmReset(false); }}>Yes, clear</button>
            <button className="btn-ghost !px-3 !py-1.5" onClick={() => setConfirmReset(false)}>Keep</button>
          </span>
        ) : (
          <button onClick={() => setConfirmReset(true)} className="text-sm text-stone-500 underline underline-offset-4 hover:text-stone-300">Reset plan progress</button>
        )}
      </div>
    </div>
  );
}

/* =============================== CHEAT-SHEET ============================ */
function Cheat() {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('All');
  const [copied, setCopied] = useState('');
  const cats = ['All', 'Collections', 'Templates', 'Reference'];

  const list = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return CHEATS.filter((c) => {
      if (cat !== 'All' && c.cat !== cat) return false;
      const hay = `${c.title} ${c.tags} ${c.note || ''} ${c.code}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [query, cat]);

  const doCopy = async (c) => {
    if (await copyText(c.code)) {
      setCopied(c.id);
      setTimeout(() => setCopied((cur) => (cur === c.id ? '' : cur)), 1600);
    }
  };

  return (
    <div>
      <SectionTitle title="Java cheat-sheet" hint="Collections, templates and edge cases. Saved on your device, so it works offline." />
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search: heap, bfs, overflow, comparator..."
        aria-label="Search the cheat-sheet"
        className="w-full rounded-xl border border-bunk-line bg-bunk-card px-4 py-3 text-stone-100 placeholder:text-stone-500 focus:border-amber-500 focus:outline-none"
      />
      <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter by category">
        {cats.map((c) => (
          <button key={c} onClick={() => setCat(c)} aria-pressed={cat === c} className={`shrink-0 rounded-full border px-4 py-1.5 text-sm ${cat === c ? 'border-amber-500 bg-amber-500 text-bunk-bg' : 'border-bunk-line text-stone-300 hover:border-amber-500/60'}`}>
            {c}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm text-stone-500" aria-live="polite">{list.length} {list.length === 1 ? 'entry' : 'entries'}</p>

      <div className="mt-2 space-y-4">
        {list.map((c) => (
          <article key={c.id} className="card">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-xl text-stone-100">{c.title}</h3>
                <p className="text-xs text-stone-500">{c.cat}</p>
              </div>
              <button onClick={() => doCopy(c)} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-bunk-line px-3 py-1.5 text-sm text-stone-200 hover:border-amber-500/60" aria-label={`Copy code for ${c.title}`}>
                {copied === c.id ? <><ICheck className="h-4 w-4 text-amber-500" /> Copied</> : <><ICopy className="h-4 w-4" /> Copy</>}
              </button>
            </div>
            {c.note && <p className="mt-2 text-sm leading-6 text-stone-400">{c.note}</p>}
            <pre className="mt-3 overflow-x-auto rounded-xl bg-bunk-bg p-3 font-mono text-[13px] leading-5 text-stone-200" tabIndex={0}><code>{c.code}</code></pre>
          </article>
        ))}
        {list.length === 0 && (
          <div className="card text-center text-stone-400">
            Nothing matches "{query}". Try one word, like heap, graph or overflow.
          </div>
        )}
      </div>
    </div>
  );
}

/* ================================== DRILL =============================== */
const MODES = [
  { id: 'all', label: 'Mixed', hint: '10 random questions' },
  { id: 'complexity', label: 'Complexity', hint: 'Big-O of loops and structures' },
  { id: 'dryrun', label: 'Dry run', hint: 'Trace the code, predict the output' },
  { id: 'java', label: 'Java traps', hint: 'Overflow, collections, patterns' },
];
const DEFAULT_STATS = { sessions: 0, attempts: 0, correct: 0, best: 0, history: [], missed: [] };

function Drill({ stats, setStats }) {
  const [phase, setPhase] = useState('menu');
  const [mode, setMode] = useState('all');
  const [queue, setQueue] = useState([]);
  const [i, setI] = useState(0);
  const [picked, setPicked] = useState(null);
  const [score, setScore] = useState(0);
  const [left, setLeft] = useState(0);
  const deadline = useRef(0);
  const q = queue[i];
  const limit = q ? (q.cat === 'dryrun' ? 75 : 45) : 0;

  const answer = (idx) => {
    if (picked !== null || !q) return;
    setPicked(idx);
    const ok = idx === q.a;
    if (ok) setScore((s) => s + 1);
    setStats((s) => ({ ...s, missed: ok ? s.missed.filter((x) => x !== q.id) : Array.from(new Set([...s.missed, q.id])).slice(-40) }));
  };

  useEffect(() => {
    if (phase !== 'run' || picked !== null || !q) return undefined;
    deadline.current = Date.now() + limit * 1000;
    setLeft(limit * 1000);
    const id = setInterval(() => {
      const l = deadline.current - Date.now();
      if (l <= 0) {
        clearInterval(id);
        setLeft(0);
        answer(-1);
      } else setLeft(l);
    }, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, i, picked, q]);

  const begin = (m) => {
    const pool = m === 'all' ? DRILLS : m === 'missed' ? DRILLS.filter((d) => stats.missed.includes(d.id)) : DRILLS.filter((d) => d.cat === m);
    const qs = shuffle(pool).slice(0, 10);
    if (!qs.length) return;
    setMode(m); setQueue(qs); setI(0); setPicked(null); setScore(0); setPhase('run');
  };

  const next = () => {
    if (i + 1 < queue.length) {
      setI(i + 1);
      setPicked(null);
      return;
    }
    const pct = Math.round((100 * score) / queue.length);
    setStats((s) => ({
      ...s,
      sessions: s.sessions + 1,
      attempts: s.attempts + queue.length,
      correct: s.correct + score,
      best: Math.max(s.best, pct),
      history: [...s.history, { d: dayKey(), s: score, n: queue.length, m: mode }].slice(-8),
    }));
    setPhase('done');
  };

  if (phase === 'run' && q) {
    const timeUp = picked === -1;
    return (
      <div>
        <div className="mb-3 flex items-center justify-between text-sm text-stone-400">
          <span>Question {i + 1} of {queue.length}</span>
          <span>Score {score}</span>
        </div>
        <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-bunk-line" role="progressbar" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.ceil(left / 1000)} aria-label="Time left">
          <div className={`h-full rounded-full ${left < 10000 && picked === null ? 'bg-rose-400' : 'bg-amber-500'}`} style={{ width: `${picked === null ? (100 * left) / (limit * 1000) : 0}%` }} />
        </div>
        <section className="card">
          <p className="font-display text-xl text-stone-100">{q.q}</p>
          {q.code && <pre className="mt-3 overflow-x-auto rounded-xl bg-bunk-bg p-3 font-mono text-[13px] leading-5 text-stone-200" tabIndex={0}><code>{q.code}</code></pre>}
          <div className="mt-4 grid gap-2">
            {q.options.map((o, oi) => {
              const isRight = picked !== null && oi === q.a;
              const isWrong = picked !== null && oi === picked && oi !== q.a;
              return (
                <button
                  key={oi}
                  onClick={() => answer(oi)}
                  disabled={picked !== null}
                  className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-left ${isRight ? 'border-emerald-400 bg-emerald-400/10 text-emerald-100' : isWrong ? 'border-rose-400 bg-rose-400/10 text-rose-100' : 'border-bunk-line text-stone-200 enabled:hover:border-amber-500/60'}`}
                >
                  <span className="mt-0.5 w-5 shrink-0 text-sm text-stone-500">{'ABCD'[oi]}</span>
                  <span className="font-mono text-sm">{o}</span>
                </button>
              );
            })}
          </div>
          {picked !== null && (
            <div className="mt-4 rounded-xl bg-bunk-raised p-4 text-sm leading-6" aria-live="polite">
              <p className={`font-medium ${picked === q.a ? 'text-emerald-300' : 'text-rose-300'}`}>
                {picked === q.a ? 'Correct.' : timeUp ? 'Time is up.' : 'Not quite.'} Answer: {q.options[q.a]}
              </p>
              <p className="mt-1 text-stone-300">{q.why}</p>
              <button onClick={next} className="btn-primary mt-4">{i + 1 < queue.length ? 'Next question' : 'See result'}</button>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (phase === 'done') {
    const pct = Math.round((100 * score) / queue.length);
    return (
      <div className="card text-center">
        <p className="text-sm text-stone-400">Session complete</p>
        <p className="mt-2 font-display text-7xl text-amber-500 tabular-nums">{score}/{queue.length}</p>
        <p className="mt-2 text-stone-300">{pct}% correct. {pct >= 80 ? 'Solid.' : pct >= 50 ? 'Getting there. Review the misses.' : 'Slow down and trace each line by hand.'}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button onClick={() => begin(mode)} className="btn-primary">Go again</button>
          {stats.missed.length > 0 && <button onClick={() => begin('missed')} className="btn-ghost">Review {stats.missed.length} missed</button>}
          <button onClick={() => setPhase('menu')} className="btn-ghost">Menu</button>
        </div>
      </div>
    );
  }

  const acc = stats.attempts ? Math.round((100 * stats.correct) / stats.attempts) : 0;
  return (
    <div>
      <SectionTitle title="Quick drill" hint="Timed questions with instant explanations. 45 seconds each, 75 for dry runs." />
      <div className="mb-4 grid grid-cols-3 gap-3">
        {[['Sessions', stats.sessions], ['Accuracy', stats.attempts ? `${acc}%` : '-'], ['Best', stats.sessions ? `${stats.best}%` : '-']].map(([l, v]) => (
          <div key={l} className="card !p-3 text-center">
            <p className="font-display text-2xl text-amber-500 tabular-nums">{v}</p>
            <p className="text-xs text-stone-400">{l}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {MODES.map((m) => (
          <button key={m.id} onClick={() => begin(m.id)} className="card text-left hover:border-amber-500/60">
            <span className="block font-medium text-stone-100">{m.label}</span>
            <span className="block text-sm text-stone-400">{m.hint}</span>
          </button>
        ))}
        {stats.missed.length > 0 && (
          <button onClick={() => begin('missed')} className="card text-left hover:border-amber-500/60 sm:col-span-2">
            <span className="block font-medium text-stone-100">Review missed questions</span>
            <span className="block text-sm text-stone-400">{stats.missed.length} waiting. Get each one right to clear it.</span>
          </button>
        )}
      </div>
      {stats.history.length > 0 && (
        <div className="card mt-4">
          <h3 className="font-display text-lg text-stone-100">Recent sessions</h3>
          <ul className="mt-2 divide-y divide-bunk-line text-sm">
            {[...stats.history].reverse().slice(0, 5).map((h, k) => (
              <li key={k} className="flex justify-between py-2 text-stone-300">
                <span>{h.d} · {MODES.find((m) => m.id === h.m)?.label || 'Review'}</span>
                <span className="tabular-nums text-amber-500">{h.s}/{h.n}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ================================= STREAK =============================== */
function computeStreak(focusLog, manual, todayIdx) {
  const lit = Array.from({ length: DAYS }, (_, i) => {
    const k = dayKey(planDate(i));
    return (focusLog[k] || 0) >= STREAK_MIN || !!manual[k];
  });
  let best = 0;
  let run = 0;
  lit.forEach((v) => {
    run = v ? run + 1 : 0;
    best = Math.max(best, run);
  });
  let cur = 0;
  let idx = Math.min(todayIdx, DAYS - 1);
  if (idx >= 0) {
    if (!lit[idx]) idx -= 1; // today is not over yet, so do not break the streak
    while (idx >= 0 && lit[idx]) { cur += 1; idx -= 1; }
  }
  return { lit, best, cur, days: lit.filter(Boolean).length };
}

function Streak({ focusLog, manual, setManual, todayIdx }) {
  const [confirm, setConfirm] = useState(false);
  const st = computeStreak(focusLog, manual, todayIdx);
  const totalMin = Object.values(focusLog).reduce((a, b) => a + b, 0);

  const tap = (i) => {
    const k = dayKey(planDate(i));
    if (i > todayIdx || (focusLog[k] || 0) >= STREAK_MIN) return;
    setManual((p) => ({ ...p, [k]: !p[k] }));
  };
  const wipe = () => {
    Object.keys(localStorage).filter((k) => k.startsWith('bunkfocus:')).forEach((k) => localStorage.removeItem(k));
    window.location.reload();
  };

  return (
    <div>
      <SectionTitle title="Streak" hint={`A day lights up after ${STREAK_MIN} focused minutes. Studied away from the timer? Tap the day to mark it yourself.`} />
      <div className="mb-4 grid grid-cols-3 gap-3">
        {[['Current streak', `${st.cur} d`], ['Best streak', `${st.best} d`], ['Focused time', fmtMin(totalMin)]].map(([l, v]) => (
          <div key={l} className="card !p-3 text-center">
            <p className="font-display text-2xl text-amber-500 tabular-nums">{v}</p>
            <p className="text-xs text-stone-400">{l}</p>
          </div>
        ))}
      </div>

      <section className="card" aria-label="14-day streak grid">
        <div className="grid grid-cols-7 gap-2">
          {Array.from({ length: DAYS }, (_, i) => {
            const d = planDate(i);
            const k = dayKey(d);
            const mins = focusLog[k] || 0;
            const lit = st.lit[i];
            const future = i > todayIdx;
            const isToday = i === todayIdx;
            return (
              <button
                key={k}
                onClick={() => tap(i)}
                disabled={future}
                aria-pressed={lit}
                aria-label={`${fmtDay(d)}: ${lit ? 'done' : future ? 'upcoming' : 'not done'}, ${mins} minutes focused`}
                className={`flex aspect-square flex-col items-center justify-center rounded-xl border text-center ${lit ? 'border-amber-500 bg-amber-500 text-bunk-bg' : future ? 'border-bunk-line text-stone-600' : 'border-stone-600 text-stone-300 hover:border-amber-500/70'} ${isToday ? 'ring-2 ring-amber-500/70 ring-offset-2 ring-offset-bunk-card' : ''}`}
              >
                <span className="text-[11px] leading-none opacity-80">{fmtWeekday(d)}</span>
                <span className="font-display text-xl leading-tight tabular-nums">{d.getDate()}</span>
                <span className="text-[10px] leading-none tabular-nums">{mins ? `${mins}m` : manual[k] ? 'set' : ' '}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-4 text-sm text-stone-400">
          {todayIdx < 0
            ? `Day 1 is ${fmtDay(planDate(0))}. Time you log before then still counts toward your total.`
            : `${st.days} of ${DAYS} days lit. Today: ${fmtMin(focusLog[dayKey()] || 0)} focused.`}
        </p>
      </section>

      <div className="mt-8 text-center">
        {confirm ? (
          <span className="inline-flex flex-wrap items-center justify-center gap-3 text-sm text-stone-300">
            Erase all BunkFocus data on this device?
            <button className="btn-ghost !px-3 !py-1.5" onClick={wipe}>Yes, erase</button>
            <button className="btn-ghost !px-3 !py-1.5" onClick={() => setConfirm(false)}>Keep</button>
          </span>
        ) : (
          <button onClick={() => setConfirm(true)} className="text-sm text-stone-500 underline underline-offset-4 hover:text-stone-300">Erase all data</button>
        )}
      </div>
    </div>
  );
}

/* ================================== APP ================================= */
const TABS = [
  { id: 'focus', label: 'Focus', Icon: IFocus },
  { id: 'plan', label: 'Plan', Icon: IPlan },
  { id: 'cheat', label: 'Cheats', Icon: ICode },
  { id: 'drill', label: 'Drill', Icon: IBolt },
  { id: 'streak', label: 'Streak', Icon: IFlame },
];

export default function App() {
  const [tab, setTab] = useState('focus');
  const [focusLog, setFocusLog] = useLocal('focusLog', {});
  const [manual, setManual] = useLocal('manualDays', {});
  const [done, setDone] = useLocal('planDone', {});
  const [goal, setGoal] = useLocal('goal', '');
  const [wake, setWake] = useLocal('wake', true);
  const [drillStats, setDrillStats] = useLocal('drillStats', DEFAULT_STATS);
  const [todayIdx, setTodayIdx] = useState(todayIndex());

  // keep "today" correct when the app stays open past midnight
  useEffect(() => {
    const id = setInterval(() => setTodayIdx(todayIndex()), 30000);
    return () => clearInterval(id);
  }, []);

  const logMinutes = useCallback(
    (m) => {
      if (m <= 0) return;
      const k = dayKey();
      setFocusLog((p) => ({ ...p, [k]: (p[k] || 0) + m }));
    },
    [setFocusLog]
  );
  const timer = useTimer(logMinutes);
  useWakeLock(timer.t.status === 'running' && wake);

  useEffect(() => {
    document.title = timer.t.status === 'running' ? `${mmss(timer.left)} · BunkFocus` : 'BunkFocus';
  }, [timer.t.status, timer.left]);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-bunk-line bg-bunk-bg/90 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <IBunk className="h-7 w-7" />
            <span className="font-display text-xl text-stone-100">BunkFocus</span>
          </div>
          {timer.t.status !== 'idle' && tab !== 'focus' && (
            <button onClick={() => setTab('focus')} className="rounded-full border border-amber-500/70 px-3 py-1 text-sm tabular-nums text-amber-400">
              {mmss(timer.left)}{timer.t.status === 'paused' ? ' paused' : ''}
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 pt-5" style={{ paddingBottom: 'calc(6.5rem + env(safe-area-inset-bottom))' }}>
        <div className={tab === 'focus' ? '' : 'hidden'}>
          <Focus timer={timer} loggedToday={focusLog[dayKey()] || 0} goal={goal} setGoal={setGoal} wake={wake} setWake={setWake} todayIdx={todayIdx} goPlan={() => setTab('plan')} />
        </div>
        <div className={tab === 'plan' ? '' : 'hidden'}><Plan done={done} setDone={setDone} todayIdx={todayIdx} /></div>
        <div className={tab === 'cheat' ? '' : 'hidden'}><Cheat /></div>
        <div className={tab === 'drill' ? '' : 'hidden'}><Drill stats={drillStats} setStats={setDrillStats} /></div>
        <div className={tab === 'streak' ? '' : 'hidden'}><Streak focusLog={focusLog} manual={manual} setManual={setManual} todayIdx={todayIdx} /></div>
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-bunk-line bg-bunk-bg/95 backdrop-blur" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} aria-label="Main">
        <ul className="mx-auto flex max-w-3xl">
          {TABS.map(({ id, label, Icon: Ico }) => {
            const active = tab === id;
            return (
              <li key={id} className="flex-1">
                <button
                  onClick={() => { setTab(id); window.scrollTo({ top: 0 }); }}
                  aria-current={active ? 'page' : undefined}
                  className={`relative flex w-full flex-col items-center gap-1 pb-2 pt-3 text-xs ${active ? 'text-amber-500' : 'text-stone-400 hover:text-stone-200'}`}
                >
                  {active && <span className="absolute inset-x-6 top-0 h-0.5 rounded-full bg-amber-500" />}
                  <Ico className="h-5 w-5" />
                  {label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
