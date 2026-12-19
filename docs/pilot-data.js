// 从 course/pilot.json 生成，供本地 HTML 直接打开。
const pilot = {
  "courseId": "ja-year1",
  "version": 1,
  "status": "draft",
  "kana": {
    "a":["あ","a"], "i":["い","i"], "u":["う","u"], "e":["え","e"], "o":["お","o"],
    "ka":["か","ka"], "ki":["き","ki"], "ku":["く","ku"], "ke":["け","ke"], "ko":["こ","ko"]
  },
  "words": {
    "home":{"display":"いえ","reading":"いえ","input":"いえ","zh":"家"},
    "station":{"display":"えき","reading":"えき","input":"えき","zh":"车站"}
  },
  "lessons": [
    {
      "id":"h01","title":"读出第一个词","requires":[],
      "activities":[
        {"type":"teachTrace","seconds":180,"items":["a","i","u","e","o"]},
        {"type":"practice","seconds":120,"questions":[["listen","e","i","e","o"],["read","o","u","a","o"]],"optionalInput":"home"},
        {"type":"word","seconds":90,"word":"home","prompt":"いえ 的第二拍是哪一个？","answer":"e","choices":["a","e"]},
        {"type":"challenge","seconds":180,"questions":[
          ["listen","u","a","u","e"],["listen","o","o","i","a"],["listen","i","u","e","i"],["listen","a","e","a","o"],["listen","e","e","o","u"],
          ["read","e","i","o","e"],["read","a","a","e","u"],["read","o","u","o","i"],["read","u","e","a","u"],["read","i","i","a","o"]
        ]},
        {"type":"summary","seconds":30}
      ]
    },
    {
      "id":"h02","title":"找到车站的标记","requires":["h01"],
      "activities":[
        {"type":"review","seconds":60,"questions":[["listen","e","e","i"],["read","o","o","u"]]},
        {"type":"teachTrace","seconds":180,"items":["ka","ki","ku","ke","ko"]},
        {"type":"practice","seconds":90,"questions":[["listen","ki","i","ki","ke"],["read","ku","ku","u","ko"]],"optionalInput":"station"},
        {"type":"word","seconds":60,"word":"station","prompt":"えき 的第二拍是哪一个？","answer":"ki","choices":["i","ki"]},
        {"type":"challenge","seconds":180,"questions":[
          ["listen","ka","a","ka","ko"],["listen","ki","ki","ke","i"],["listen","ku","ko","u","ku"],["listen","ke","ke","ki","e"],["listen","ko","ku","ko","o"],
          ["read","ki","ke","i","ki"],["read","ke","e","ke","ki"],["read","ko","ko","o","ku"],["read","ku","u","ko","ku"],["read","ka","ka","a","ki"]
        ]},
        {"type":"summary","seconds":30}
      ]
    }
  ],
  "assets": {}
}
