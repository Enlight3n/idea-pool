/* 灵光库 v2 · js/dedup.js
 * 毫秒级全库四区（含已完成归档与冷宫）中文 2-gram + Dice 重叠度模糊查重纯函数引擎
 */
(function (root) {
  'use strict';

  var SECTION_LABELS = {
    todo: 'Now',
    pool: 'Next',
    ice: 'Later',
    done: '已完成'
  };

  function cleanForCompare(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/(^|\s)#[^\s#]+/g, '')
      .replace(/[\s，。！？、；：（）()【】\[\]\-—_,.!?;:'"`·/\\]+/g, '');
  }

  function makeBigrams(cleaned) {
    var set = {};
    var count = 0;
    for (var i = 0; i < cleaned.length - 1; i++) {
      var bg = cleaned.slice(i, i + 2);
      if (!set[bg]) {
        set[bg] = true;
        count++;
      }
    }
    return { map: set, size: count };
  }

  function scoreSimilarity(queryClean, queryBigrams, item) {
    var titleClean = cleanForCompare(item.text);
    if (!titleClean) return 0;

    if (titleClean.indexOf(queryClean) !== -1) return 1.0;
    if (titleClean.length >= 2 && queryClean.indexOf(titleClean) !== -1) return 0.9;

    var detailClean = cleanForCompare(String(item.detail || '').slice(0, 180));
    var detailHit = detailClean && detailClean.indexOf(queryClean) !== -1 ? 0.68 : 0;

    if (queryBigrams.size === 0 || titleClean.length < 2) {
      return detailHit;
    }

    var targetBg = makeBigrams(titleClean);
    if (targetBg.size === 0) return detailHit;

    var overlap = 0;
    Object.keys(queryBigrams.map).forEach(function (k) {
      if (targetBg.map[k]) overlap++;
    });

    if (overlap === 0) return detailHit;

    var coverage = overlap / queryBigrams.size;
    var dice = (2 * overlap) / (queryBigrams.size + targetBg.size);
    return Math.max(detailHit, coverage * 0.8, dice);
  }

  function findSimilarIdeas(rawInput, boardData, excludeId, limit) {
    var qClean = cleanForCompare(rawInput);
    if (qClean.length < 2) return [];

    var maxResults = limit || 4;
    var qBigrams = makeBigrams(qClean);
    var hits = [];

    ['todo', 'pool', 'ice', 'done'].forEach(function (sec) {
      var arr = (boardData && boardData[sec]) || [];
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i];
        if (excludeId && it.id === excludeId) continue;
        var sc = scoreSimilarity(qClean, qBigrams, it);
        if (sc >= 0.28) {
          hits.push({
            id: it.id,
            text: it.text,
            section: sec,
            sectionLabel: SECTION_LABELS[sec],
            score: sc
          });
        }
      }
    });

    hits.sort(function (a, b) { return b.score - a.score; });
    return hits.slice(0, maxResults);
  }

  root.IdeaPool = root.IdeaPool || {};
  root.IdeaPool.Dedup = {
    SECTION_LABELS: SECTION_LABELS,
    findSimilarIdeas: findSimilarIdeas
  };
})(window);
