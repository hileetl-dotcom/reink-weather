import type { LocationRef } from './schemas.js';
import {
  TAIWAN_COUNTIES,
  findTaiwanCountyById,
  findTaiwanCountyByName,
  normalizeTaiwanCountyName,
} from './taiwan-counties.js';

/**
 * 各縣市對應中央氣象署 CWA 鄉鎮天氣預報資料集代碼（F-D0047-001 ~ F-D0047-087）：
 * - threeDay：未來 3 天逐 3 小時預報（單數跳 4，實際涵蓋約 3–4 天逐 3 小時）
 * - oneWeek：未來 1 週逐 12 小時預報
 */
export interface CwaCountyDatasetIds {
  readonly countyId: string;
  readonly county: string;
  readonly threeDay: string;
  readonly oneWeek: string;
}

export const CWA_COUNTY_DATASET_IDS: readonly CwaCountyDatasetIds[] = [
  { countyId: 'tw-keelung', county: '基隆市', threeDay: 'F-D0047-049', oneWeek: 'F-D0047-051' },
  { countyId: 'tw-taipei', county: '臺北市', threeDay: 'F-D0047-061', oneWeek: 'F-D0047-063' },
  { countyId: 'tw-new-taipei', county: '新北市', threeDay: 'F-D0047-069', oneWeek: 'F-D0047-071' },
  { countyId: 'tw-taoyuan', county: '桃園市', threeDay: 'F-D0047-005', oneWeek: 'F-D0047-007' },
  { countyId: 'tw-hsinchu-city', county: '新竹市', threeDay: 'F-D0047-053', oneWeek: 'F-D0047-055' },
  { countyId: 'tw-hsinchu-county', county: '新竹縣', threeDay: 'F-D0047-009', oneWeek: 'F-D0047-011' },
  { countyId: 'tw-miaoli', county: '苗栗縣', threeDay: 'F-D0047-013', oneWeek: 'F-D0047-015' },
  { countyId: 'tw-taichung', county: '臺中市', threeDay: 'F-D0047-073', oneWeek: 'F-D0047-075' },
  { countyId: 'tw-changhua', county: '彰化縣', threeDay: 'F-D0047-017', oneWeek: 'F-D0047-019' },
  { countyId: 'tw-nantou', county: '南投縣', threeDay: 'F-D0047-021', oneWeek: 'F-D0047-023' },
  { countyId: 'tw-yunlin', county: '雲林縣', threeDay: 'F-D0047-025', oneWeek: 'F-D0047-027' },
  { countyId: 'tw-chiayi-city', county: '嘉義市', threeDay: 'F-D0047-057', oneWeek: 'F-D0047-059' },
  { countyId: 'tw-chiayi-county', county: '嘉義縣', threeDay: 'F-D0047-029', oneWeek: 'F-D0047-031' },
  { countyId: 'tw-tainan', county: '臺南市', threeDay: 'F-D0047-077', oneWeek: 'F-D0047-079' },
  { countyId: 'tw-kaohsiung', county: '高雄市', threeDay: 'F-D0047-065', oneWeek: 'F-D0047-067' },
  { countyId: 'tw-pingtung', county: '屏東縣', threeDay: 'F-D0047-033', oneWeek: 'F-D0047-035' },
  { countyId: 'tw-yilan', county: '宜蘭縣', threeDay: 'F-D0047-001', oneWeek: 'F-D0047-003' },
  { countyId: 'tw-hualien', county: '花蓮縣', threeDay: 'F-D0047-041', oneWeek: 'F-D0047-043' },
  { countyId: 'tw-taitung', county: '臺東縣', threeDay: 'F-D0047-037', oneWeek: 'F-D0047-039' },
  { countyId: 'tw-penghu', county: '澎湖縣', threeDay: 'F-D0047-045', oneWeek: 'F-D0047-047' },
  { countyId: 'tw-kinmen', county: '金門縣', threeDay: 'F-D0047-085', oneWeek: 'F-D0047-087' },
  { countyId: 'tw-lienchiang', county: '連江縣', threeDay: 'F-D0047-081', oneWeek: 'F-D0047-083' },
] as const;

/**
 * 台灣 22 縣市 × 368 鄉鎮市區標準對照表（對齊中央氣象署 CWA F-D0047 行政區名稱與座標，統一使用正體「臺」字）。
 */
export const TAIWAN_TOWNSHIPS: readonly LocationRef[] = [
  // 基隆市 (7)
  { id: 'tw-keelung-zhongzheng', name: '基隆市中正區', countryCode: 'TW', county: '基隆市', township: '中正區', lat: 25.1532, lon: 121.7594 },
  { id: 'tw-keelung-qidu', name: '基隆市七堵區', countryCode: 'TW', county: '基隆市', township: '七堵區', lat: 25.0976, lon: 121.705 },
  { id: 'tw-keelung-nuannuan', name: '基隆市暖暖區', countryCode: 'TW', county: '基隆市', township: '暖暖區', lat: 25.1019, lon: 121.7277 },
  { id: 'tw-keelung-renai', name: '基隆市仁愛區', countryCode: 'TW', county: '基隆市', township: '仁愛區', lat: 25.1294, lon: 121.7326 },
  { id: 'tw-keelung-zhongshan', name: '基隆市中山區', countryCode: 'TW', county: '基隆市', township: '中山區', lat: 25.1547, lon: 121.7215 },
  { id: 'tw-keelung-anle', name: '基隆市安樂區', countryCode: 'TW', county: '基隆市', township: '安樂區', lat: 25.1228, lon: 121.715 },
  { id: 'tw-keelung-xinyi', name: '基隆市信義區', countryCode: 'TW', county: '基隆市', township: '信義區', lat: 25.1313, lon: 121.7431 },
  // 臺北市 (12)
  { id: 'tw-taipei-songshan', name: '臺北市松山區', countryCode: 'TW', county: '臺北市', township: '松山區', lat: 25.0516, lon: 121.569 },
  { id: 'tw-taipei-xinyi', name: '臺北市信義區', countryCode: 'TW', county: '臺北市', township: '信義區', lat: 25.0351, lon: 121.5587 },
  { id: 'tw-taipei-daan', name: '臺北市大安區', countryCode: 'TW', county: '臺北市', township: '大安區', lat: 25.0282, lon: 121.5264 },
  { id: 'tw-taipei-zhongshan', name: '臺北市中山區', countryCode: 'TW', county: '臺北市', township: '中山區', lat: 25.0663, lon: 121.5253 },
  { id: 'tw-taipei-zhongzheng', name: '臺北市中正區', countryCode: 'TW', county: '臺北市', township: '中正區', lat: 25.0461, lon: 121.5166 },
  { id: 'tw-taipei-datong', name: '臺北市大同區', countryCode: 'TW', county: '臺北市', township: '大同區', lat: 25.068, lon: 121.5072 },
  { id: 'tw-taipei-wanhua', name: '臺北市萬華區', countryCode: 'TW', county: '臺北市', township: '萬華區', lat: 25.0367, lon: 121.4916 },
  { id: 'tw-taipei-wenshan', name: '臺北市文山區', countryCode: 'TW', county: '臺北市', township: '文山區', lat: 24.9914, lon: 121.5618 },
  { id: 'tw-taipei-nangang', name: '臺北市南港區', countryCode: 'TW', county: '臺北市', township: '南港區', lat: 25.0563, lon: 121.5985 },
  { id: 'tw-taipei-neihu', name: '臺北市內湖區', countryCode: 'TW', county: '臺北市', township: '內湖區', lat: 25.0712, lon: 121.5807 },
  { id: 'tw-taipei-shilin', name: '臺北市士林區', countryCode: 'TW', county: '臺北市', township: '士林區', lat: 25.0946, lon: 121.5115 },
  { id: 'tw-taipei-beitou', name: '臺北市北投區', countryCode: 'TW', county: '臺北市', township: '北投區', lat: 25.1341, lon: 121.4946 },
  // 新北市 (29)
  { id: 'tw-new-taipei-banqiao', name: '新北市板橋區', countryCode: 'TW', county: '新北市', township: '板橋區', lat: 25.0115, lon: 121.4509 },
  { id: 'tw-new-taipei-sanchong', name: '新北市三重區', countryCode: 'TW', county: '新北市', township: '三重區', lat: 25.0627, lon: 121.4801 },
  { id: 'tw-new-taipei-zhonghe', name: '新北市中和區', countryCode: 'TW', county: '新北市', township: '中和區', lat: 25.0004, lon: 121.4928 },
  { id: 'tw-new-taipei-yonghe', name: '新北市永和區', countryCode: 'TW', county: '新北市', township: '永和區', lat: 25.0109, lon: 121.512 },
  { id: 'tw-new-taipei-xinzhuang', name: '新北市新莊區', countryCode: 'TW', county: '新北市', township: '新莊區', lat: 25.0376, lon: 121.4423 },
  { id: 'tw-new-taipei-xindian', name: '新北市新店區', countryCode: 'TW', county: '新北市', township: '新店區', lat: 24.9692, lon: 121.5334 },
  { id: 'tw-new-taipei-shulin', name: '新北市樹林區', countryCode: 'TW', county: '新北市', township: '樹林區', lat: 24.9917, lon: 121.4166 },
  { id: 'tw-new-taipei-yingge', name: '新北市鶯歌區', countryCode: 'TW', county: '新北市', township: '鶯歌區', lat: 24.9578, lon: 121.3462 },
  { id: 'tw-new-taipei-sanxia', name: '新北市三峽區', countryCode: 'TW', county: '新北市', township: '三峽區', lat: 24.9361, lon: 121.3608 },
  { id: 'tw-new-taipei-tamsui', name: '新北市淡水區', countryCode: 'TW', county: '新北市', township: '淡水區', lat: 25.1889, lon: 121.4357 },
  { id: 'tw-new-taipei-xizhi', name: '新北市汐止區', countryCode: 'TW', county: '新北市', township: '汐止區', lat: 25.0656, lon: 121.6507 },
  { id: 'tw-new-taipei-ruifang', name: '新北市瑞芳區', countryCode: 'TW', county: '新北市', township: '瑞芳區', lat: 25.1107, lon: 121.8018 },
  { id: 'tw-new-taipei-tucheng', name: '新北市土城區', countryCode: 'TW', county: '新北市', township: '土城區', lat: 24.9742, lon: 121.4347 },
  { id: 'tw-new-taipei-luzhou', name: '新北市蘆洲區', countryCode: 'TW', county: '新北市', township: '蘆洲區', lat: 25.0867, lon: 121.4657 },
  { id: 'tw-new-taipei-wugu', name: '新北市五股區', countryCode: 'TW', county: '新北市', township: '五股區', lat: 25.085, lon: 121.4297 },
  { id: 'tw-new-taipei-taishan', name: '新北市泰山區', countryCode: 'TW', county: '新北市', township: '泰山區', lat: 25.0611, lon: 121.4233 },
  { id: 'tw-new-taipei-linkou', name: '新北市林口區', countryCode: 'TW', county: '新北市', township: '林口區', lat: 25.0787, lon: 121.3806 },
  { id: 'tw-new-taipei-shenkeng', name: '新北市深坑區', countryCode: 'TW', county: '新北市', township: '深坑區', lat: 25.0042, lon: 121.6077 },
  { id: 'tw-new-taipei-shiding', name: '新北市石碇區', countryCode: 'TW', county: '新北市', township: '石碇區', lat: 24.9933, lon: 121.6497 },
  { id: 'tw-new-taipei-pinglin', name: '新北市坪林區', countryCode: 'TW', county: '新北市', township: '坪林區', lat: 24.9379, lon: 121.7036 },
  { id: 'tw-new-taipei-sanzhi', name: '新北市三芝區', countryCode: 'TW', county: '新北市', township: '三芝區', lat: 25.2596, lon: 121.4926 },
  { id: 'tw-new-taipei-shimen', name: '新北市石門區', countryCode: 'TW', county: '新北市', township: '石門區', lat: 25.2931, lon: 121.5594 },
  { id: 'tw-new-taipei-bali', name: '新北市八里區', countryCode: 'TW', county: '新北市', township: '八里區', lat: 25.1512, lon: 121.3932 },
  { id: 'tw-new-taipei-pingxi', name: '新北市平溪區', countryCode: 'TW', county: '新北市', township: '平溪區', lat: 25.0284, lon: 121.73 },
  { id: 'tw-new-taipei-shuangxi', name: '新北市雙溪區', countryCode: 'TW', county: '新北市', township: '雙溪區', lat: 25.0356, lon: 121.8575 },
  { id: 'tw-new-taipei-gongliao', name: '新北市貢寮區', countryCode: 'TW', county: '新北市', township: '貢寮區', lat: 25.0236, lon: 121.9021 },
  { id: 'tw-new-taipei-jinshan', name: '新北市金山區', countryCode: 'TW', county: '新北市', township: '金山區', lat: 25.2242, lon: 121.6283 },
  { id: 'tw-new-taipei-wanli', name: '新北市萬里區', countryCode: 'TW', county: '新北市', township: '萬里區', lat: 25.1798, lon: 121.6814 },
  { id: 'tw-new-taipei-wulai', name: '新北市烏來區', countryCode: 'TW', county: '新北市', township: '烏來區', lat: 24.8737, lon: 121.54 },
  // 桃園市 (13)
  { id: 'tw-taoyuan-taoyuan', name: '桃園市桃園區', countryCode: 'TW', county: '桃園市', township: '桃園區', lat: 24.9957, lon: 121.2935 },
  { id: 'tw-taoyuan-zhongli', name: '桃園市中壢區', countryCode: 'TW', county: '桃園市', township: '中壢區', lat: 24.9675, lon: 121.2169 },
  { id: 'tw-taoyuan-daxi', name: '桃園市大溪區', countryCode: 'TW', county: '桃園市', township: '大溪區', lat: 24.8823, lon: 121.2789 },
  { id: 'tw-taoyuan-yangmei', name: '桃園市楊梅區', countryCode: 'TW', county: '桃園市', township: '楊梅區', lat: 24.9094, lon: 121.1376 },
  { id: 'tw-taoyuan-luzhu', name: '桃園市蘆竹區', countryCode: 'TW', county: '桃園市', township: '蘆竹區', lat: 25.0487, lon: 121.2871 },
  { id: 'tw-taoyuan-dayuan', name: '桃園市大園區', countryCode: 'TW', county: '桃園市', township: '大園區', lat: 25.0657, lon: 121.1873 },
  { id: 'tw-taoyuan-guishan', name: '桃園市龜山區', countryCode: 'TW', county: '桃園市', township: '龜山區', lat: 24.9943, lon: 121.3297 },
  { id: 'tw-taoyuan-bade', name: '桃園市八德區', countryCode: 'TW', county: '桃園市', township: '八德區', lat: 24.9307, lon: 121.2764 },
  { id: 'tw-taoyuan-longtan', name: '桃園市龍潭區', countryCode: 'TW', county: '桃園市', township: '龍潭區', lat: 24.8726, lon: 121.2141 },
  { id: 'tw-taoyuan-pingzhen', name: '桃園市平鎮區', countryCode: 'TW', county: '桃園市', township: '平鎮區', lat: 24.9474, lon: 121.21 },
  { id: 'tw-taoyuan-xinwu', name: '桃園市新屋區', countryCode: 'TW', county: '桃園市', township: '新屋區', lat: 24.9743, lon: 121.0973 },
  { id: 'tw-taoyuan-guanyin', name: '桃園市觀音區', countryCode: 'TW', county: '桃園市', township: '觀音區', lat: 25.0382, lon: 121.0737 },
  { id: 'tw-taoyuan-fuxing', name: '桃園市復興區', countryCode: 'TW', county: '桃園市', township: '復興區', lat: 24.8203, lon: 121.3434 },
  // 新竹市 (3)
  { id: 'tw-hsinchu-city-east', name: '新竹市東區', countryCode: 'TW', county: '新竹市', township: '東區', lat: 24.807, lon: 120.9653 },
  { id: 'tw-hsinchu-city-north', name: '新竹市北區', countryCode: 'TW', county: '新竹市', township: '北區', lat: 24.8181, lon: 120.9621 },
  { id: 'tw-hsinchu-city-xiangshan', name: '新竹市香山區', countryCode: 'TW', county: '新竹市', township: '香山區', lat: 24.7988, lon: 120.9338 },
  // 新竹縣 (13)
  { id: 'tw-hsinchu-county-zhubei', name: '新竹縣竹北市', countryCode: 'TW', county: '新竹縣', township: '竹北市', lat: 24.8412, lon: 120.9957 },
  { id: 'tw-hsinchu-county-zhudong', name: '新竹縣竹東鎮', countryCode: 'TW', county: '新竹縣', township: '竹東鎮', lat: 24.7385, lon: 121.0835 },
  { id: 'tw-hsinchu-county-xinpu', name: '新竹縣新埔鎮', countryCode: 'TW', county: '新竹縣', township: '新埔鎮', lat: 24.8297, lon: 121.0631 },
  { id: 'tw-hsinchu-county-guanxi', name: '新竹縣關西鎮', countryCode: 'TW', county: '新竹縣', township: '關西鎮', lat: 24.7942, lon: 121.1676 },
  { id: 'tw-hsinchu-county-hukou', name: '新竹縣湖口鄉', countryCode: 'TW', county: '新竹縣', township: '湖口鄉', lat: 24.9027, lon: 121.0398 },
  { id: 'tw-hsinchu-county-xinfeng', name: '新竹縣新豐鄉', countryCode: 'TW', county: '新竹縣', township: '新豐鄉', lat: 24.9025, lon: 120.9773 },
  { id: 'tw-hsinchu-county-qionglin', name: '新竹縣芎林鄉', countryCode: 'TW', county: '新竹縣', township: '芎林鄉', lat: 24.7751, lon: 121.0737 },
  { id: 'tw-hsinchu-county-hengshan', name: '新竹縣橫山鄉', countryCode: 'TW', county: '新竹縣', township: '橫山鄉', lat: 24.7186, lon: 121.1333 },
  { id: 'tw-hsinchu-county-beipu', name: '新竹縣北埔鄉', countryCode: 'TW', county: '新竹縣', township: '北埔鄉', lat: 24.7037, lon: 121.0482 },
  { id: 'tw-hsinchu-county-baoshan', name: '新竹縣寶山鄉', countryCode: 'TW', county: '新竹縣', township: '寶山鄉', lat: 24.7674, lon: 120.983 },
  { id: 'tw-hsinchu-county-emei', name: '新竹縣峨眉鄉', countryCode: 'TW', county: '新竹縣', township: '峨眉鄉', lat: 24.6905, lon: 121.0114 },
  { id: 'tw-hsinchu-county-jianshi', name: '新竹縣尖石鄉', countryCode: 'TW', county: '新竹縣', township: '尖石鄉', lat: 24.707, lon: 121.1933 },
  { id: 'tw-hsinchu-county-wufeng', name: '新竹縣五峰鄉', countryCode: 'TW', county: '新竹縣', township: '五峰鄉', lat: 24.6339, lon: 121.1114 },
  // 苗栗縣 (18)
  { id: 'tw-miaoli-miaoli', name: '苗栗縣苗栗市', countryCode: 'TW', county: '苗栗縣', township: '苗栗市', lat: 24.5633, lon: 120.811 },
  { id: 'tw-miaoli-yuanli', name: '苗栗縣苑裡鎮', countryCode: 'TW', county: '苗栗縣', township: '苑裡鎮', lat: 24.4414, lon: 120.645 },
  { id: 'tw-miaoli-tongxiao', name: '苗栗縣通霄鎮', countryCode: 'TW', county: '苗栗縣', township: '通霄鎮', lat: 24.4931, lon: 120.6761 },
  { id: 'tw-miaoli-zhunan', name: '苗栗縣竹南鎮', countryCode: 'TW', county: '苗栗縣', township: '竹南鎮', lat: 24.6857, lon: 120.8653 },
  { id: 'tw-miaoli-toufen', name: '苗栗縣頭份市', countryCode: 'TW', county: '苗栗縣', township: '頭份市', lat: 24.6879, lon: 120.9048 },
  { id: 'tw-miaoli-houlong', name: '苗栗縣後龍鎮', countryCode: 'TW', county: '苗栗縣', township: '後龍鎮', lat: 24.6154, lon: 120.7838 },
  { id: 'tw-miaoli-zhuolan', name: '苗栗縣卓蘭鎮', countryCode: 'TW', county: '苗栗縣', township: '卓蘭鎮', lat: 24.3146, lon: 120.8164 },
  { id: 'tw-miaoli-dahu', name: '苗栗縣大湖鄉', countryCode: 'TW', county: '苗栗縣', township: '大湖鄉', lat: 24.4252, lon: 120.858 },
  { id: 'tw-miaoli-gongguan', name: '苗栗縣公館鄉', countryCode: 'TW', county: '苗栗縣', township: '公館鄉', lat: 24.5076, lon: 120.8203 },
  { id: 'tw-miaoli-tongluo', name: '苗栗縣銅鑼鄉', countryCode: 'TW', county: '苗栗縣', township: '銅鑼鄉', lat: 24.4888, lon: 120.7797 },
  { id: 'tw-miaoli-nanzhuang', name: '苗栗縣南庄鄉', countryCode: 'TW', county: '苗栗縣', township: '南庄鄉', lat: 24.5989, lon: 120.9922 },
  { id: 'tw-miaoli-touwu', name: '苗栗縣頭屋鄉', countryCode: 'TW', county: '苗栗縣', township: '頭屋鄉', lat: 24.5795, lon: 120.8429 },
  { id: 'tw-miaoli-sanyi', name: '苗栗縣三義鄉', countryCode: 'TW', county: '苗栗縣', township: '三義鄉', lat: 24.4146, lon: 120.762 },
  { id: 'tw-miaoli-xihu', name: '苗栗縣西湖鄉', countryCode: 'TW', county: '苗栗縣', township: '西湖鄉', lat: 24.5584, lon: 120.7492 },
  { id: 'tw-miaoli-zaoqiao', name: '苗栗縣造橋鄉', countryCode: 'TW', county: '苗栗縣', township: '造橋鄉', lat: 24.6402, lon: 120.8573 },
  { id: 'tw-miaoli-sanwan', name: '苗栗縣三灣鄉', countryCode: 'TW', county: '苗栗縣', township: '三灣鄉', lat: 24.6549, lon: 120.9486 },
  { id: 'tw-miaoli-shitan', name: '苗栗縣獅潭鄉', countryCode: 'TW', county: '苗栗縣', township: '獅潭鄉', lat: 24.5413, lon: 120.9119 },
  { id: 'tw-miaoli-taian', name: '苗栗縣泰安鄉', countryCode: 'TW', county: '苗栗縣', township: '泰安鄉', lat: 24.449, lon: 120.8998 },
  // 臺中市 (29)
  { id: 'tw-taichung-central', name: '臺中市中區', countryCode: 'TW', county: '臺中市', township: '中區', lat: 24.1457, lon: 120.6712 },
  { id: 'tw-taichung-east', name: '臺中市東區', countryCode: 'TW', county: '臺中市', township: '東區', lat: 24.1384, lon: 120.6955 },
  { id: 'tw-taichung-south', name: '臺中市南區', countryCode: 'TW', county: '臺中市', township: '南區', lat: 24.1188, lon: 120.6557 },
  { id: 'tw-taichung-west', name: '臺中市西區', countryCode: 'TW', county: '臺中市', township: '西區', lat: 24.1429, lon: 120.6629 },
  { id: 'tw-taichung-north', name: '臺中市北區', countryCode: 'TW', county: '臺中市', township: '北區', lat: 24.1677, lon: 120.674 },
  { id: 'tw-taichung-xitun', name: '臺中市西屯區', countryCode: 'TW', county: '臺中市', township: '西屯區', lat: 24.1673, lon: 120.6256 },
  { id: 'tw-taichung-nantun', name: '臺中市南屯區', countryCode: 'TW', county: '臺中市', township: '南屯區', lat: 24.1401, lon: 120.6346 },
  { id: 'tw-taichung-beitun', name: '臺中市北屯區', countryCode: 'TW', county: '臺中市', township: '北屯區', lat: 24.1847, lon: 120.6784 },
  { id: 'tw-taichung-fengyuan', name: '臺中市豐原區', countryCode: 'TW', county: '臺中市', township: '豐原區', lat: 24.2439, lon: 120.71 },
  { id: 'tw-taichung-dongshi', name: '臺中市東勢區', countryCode: 'TW', county: '臺中市', township: '東勢區', lat: 24.2603, lon: 120.8198 },
  { id: 'tw-taichung-dajia', name: '臺中市大甲區', countryCode: 'TW', county: '臺中市', township: '大甲區', lat: 24.3508, lon: 120.6143 },
  { id: 'tw-taichung-qingshui', name: '臺中市清水區', countryCode: 'TW', county: '臺中市', township: '清水區', lat: 24.2702, lon: 120.5516 },
  { id: 'tw-taichung-shalu', name: '臺中市沙鹿區', countryCode: 'TW', county: '臺中市', township: '沙鹿區', lat: 24.2351, lon: 120.5581 },
  { id: 'tw-taichung-wuqi', name: '臺中市梧棲區', countryCode: 'TW', county: '臺中市', township: '梧棲區', lat: 24.2567, lon: 120.5237 },
  { id: 'tw-taichung-houli', name: '臺中市后里區', countryCode: 'TW', county: '臺中市', township: '后里區', lat: 24.3067, lon: 120.7026 },
  { id: 'tw-taichung-shengang', name: '臺中市神岡區', countryCode: 'TW', county: '臺中市', township: '神岡區', lat: 24.2596, lon: 120.6532 },
  { id: 'tw-taichung-tanzi', name: '臺中市潭子區', countryCode: 'TW', county: '臺中市', township: '潭子區', lat: 24.2112, lon: 120.697 },
  { id: 'tw-taichung-daya', name: '臺中市大雅區', countryCode: 'TW', county: '臺中市', township: '大雅區', lat: 24.2309, lon: 120.6397 },
  { id: 'tw-taichung-xinshe', name: '臺中市新社區', countryCode: 'TW', county: '臺中市', township: '新社區', lat: 24.2355, lon: 120.8014 },
  { id: 'tw-taichung-shigang', name: '臺中市石岡區', countryCode: 'TW', county: '臺中市', township: '石岡區', lat: 24.2767, lon: 120.7719 },
  { id: 'tw-taichung-waipu', name: '臺中市外埔區', countryCode: 'TW', county: '臺中市', township: '外埔區', lat: 24.3338, lon: 120.6462 },
  { id: 'tw-taichung-daan', name: '臺中市大安區', countryCode: 'TW', county: '臺中市', township: '大安區', lat: 24.348, lon: 120.5784 },
  { id: 'tw-taichung-wuri', name: '臺中市烏日區', countryCode: 'TW', county: '臺中市', township: '烏日區', lat: 24.1065, lon: 120.6156 },
  { id: 'tw-taichung-dadu', name: '臺中市大肚區', countryCode: 'TW', county: '臺中市', township: '大肚區', lat: 24.1529, lon: 120.5376 },
  { id: 'tw-taichung-longjing', name: '臺中市龍井區', countryCode: 'TW', county: '臺中市', township: '龍井區', lat: 24.1943, lon: 120.5376 },
  { id: 'tw-taichung-wufeng', name: '臺中市霧峰區', countryCode: 'TW', county: '臺中市', township: '霧峰區', lat: 24.0628, lon: 120.692 },
  { id: 'tw-taichung-taiping', name: '臺中市太平區', countryCode: 'TW', county: '臺中市', township: '太平區', lat: 24.1282, lon: 120.7102 },
  { id: 'tw-taichung-dali', name: '臺中市大里區', countryCode: 'TW', county: '臺中市', township: '大里區', lat: 24.1012, lon: 120.6695 },
  { id: 'tw-taichung-heping', name: '臺中市和平區', countryCode: 'TW', county: '臺中市', township: '和平區', lat: 24.1766, lon: 120.8755 },
  // 彰化縣 (26)
  { id: 'tw-changhua-changhua', name: '彰化縣彰化市', countryCode: 'TW', county: '彰化縣', township: '彰化市', lat: 24.0826, lon: 120.5341 },
  { id: 'tw-changhua-lukang', name: '彰化縣鹿港鎮', countryCode: 'TW', county: '彰化縣', township: '鹿港鎮', lat: 24.059, lon: 120.4269 },
  { id: 'tw-changhua-hemei', name: '彰化縣和美鎮', countryCode: 'TW', county: '彰化縣', township: '和美鎮', lat: 24.1102, lon: 120.4861 },
  { id: 'tw-changhua-xianxi', name: '彰化縣線西鄉', countryCode: 'TW', county: '彰化縣', township: '線西鄉', lat: 24.1323, lon: 120.4626 },
  { id: 'tw-changhua-shengang', name: '彰化縣伸港鄉', countryCode: 'TW', county: '彰化縣', township: '伸港鄉', lat: 24.1616, lon: 120.478 },
  { id: 'tw-changhua-fuxing', name: '彰化縣福興鄉', countryCode: 'TW', county: '彰化縣', township: '福興鄉', lat: 24.0497, lon: 120.4357 },
  { id: 'tw-changhua-xiushui', name: '彰化縣秀水鄉', countryCode: 'TW', county: '彰化縣', township: '秀水鄉', lat: 24.037, lon: 120.4947 },
  { id: 'tw-changhua-huatan', name: '彰化縣花壇鄉', countryCode: 'TW', county: '彰化縣', township: '花壇鄉', lat: 24.0314, lon: 120.5301 },
  { id: 'tw-changhua-fenyuan', name: '彰化縣芬園鄉', countryCode: 'TW', county: '彰化縣', township: '芬園鄉', lat: 24.0154, lon: 120.6208 },
  { id: 'tw-changhua-yuanlin', name: '彰化縣員林市', countryCode: 'TW', county: '彰化縣', township: '員林市', lat: 23.9608, lon: 120.5662 },
  { id: 'tw-changhua-xihu', name: '彰化縣溪湖鎮', countryCode: 'TW', county: '彰化縣', township: '溪湖鎮', lat: 23.9679, lon: 120.4754 },
  { id: 'tw-changhua-tianzhong', name: '彰化縣田中鎮', countryCode: 'TW', county: '彰化縣', township: '田中鎮', lat: 23.8632, lon: 120.5728 },
  { id: 'tw-changhua-dacun', name: '彰化縣大村鄉', countryCode: 'TW', county: '彰化縣', township: '大村鄉', lat: 23.9952, lon: 120.5391 },
  { id: 'tw-changhua-puyan', name: '彰化縣埔鹽鄉', countryCode: 'TW', county: '彰化縣', township: '埔鹽鄉', lat: 24.002, lon: 120.4554 },
  { id: 'tw-changhua-puxin', name: '彰化縣埔心鄉', countryCode: 'TW', county: '彰化縣', township: '埔心鄉', lat: 23.9547, lon: 120.5354 },
  { id: 'tw-changhua-yongjing', name: '彰化縣永靖鄉', countryCode: 'TW', county: '彰化縣', township: '永靖鄉', lat: 23.9264, lon: 120.5396 },
  { id: 'tw-changhua-shetou', name: '彰化縣社頭鄉', countryCode: 'TW', county: '彰化縣', township: '社頭鄉', lat: 23.8985, lon: 120.5777 },
  { id: 'tw-changhua-ershui', name: '彰化縣二水鄉', countryCode: 'TW', county: '彰化縣', township: '二水鄉', lat: 23.8084, lon: 120.6108 },
  { id: 'tw-changhua-beidou', name: '彰化縣北斗鎮', countryCode: 'TW', county: '彰化縣', township: '北斗鎮', lat: 23.8633, lon: 120.5137 },
  { id: 'tw-changhua-erlin', name: '彰化縣二林鎮', countryCode: 'TW', county: '彰化縣', township: '二林鎮', lat: 23.9015, lon: 120.3662 },
  { id: 'tw-changhua-tianwei', name: '彰化縣田尾鄉', countryCode: 'TW', county: '彰化縣', township: '田尾鄉', lat: 23.8939, lon: 120.5178 },
  { id: 'tw-changhua-pitou', name: '彰化縣埤頭鄉', countryCode: 'TW', county: '彰化縣', township: '埤頭鄉', lat: 23.8933, lon: 120.454 },
  { id: 'tw-changhua-fangyuan', name: '彰化縣芳苑鄉', countryCode: 'TW', county: '彰化縣', township: '芳苑鄉', lat: 23.9261, lon: 120.3122 },
  { id: 'tw-changhua-dacheng', name: '彰化縣大城鄉', countryCode: 'TW', county: '彰化縣', township: '大城鄉', lat: 23.854, lon: 120.3128 },
  { id: 'tw-changhua-zhutang', name: '彰化縣竹塘鄉', countryCode: 'TW', county: '彰化縣', township: '竹塘鄉', lat: 23.8622, lon: 120.4197 },
  { id: 'tw-changhua-xizhou', name: '彰化縣溪州鄉', countryCode: 'TW', county: '彰化縣', township: '溪州鄉', lat: 23.8534, lon: 120.4909 },
  // 南投縣 (13)
  { id: 'tw-nantou-nantou', name: '南投縣南投市', countryCode: 'TW', county: '南投縣', township: '南投市', lat: 23.9133, lon: 120.6792 },
  { id: 'tw-nantou-puli', name: '南投縣埔里鎮', countryCode: 'TW', county: '南投縣', township: '埔里鎮', lat: 23.9683, lon: 120.9611 },
  { id: 'tw-nantou-caotun', name: '南投縣草屯鎮', countryCode: 'TW', county: '南投縣', township: '草屯鎮', lat: 23.9755, lon: 120.6721 },
  { id: 'tw-nantou-zhushan', name: '南投縣竹山鎮', countryCode: 'TW', county: '南投縣', township: '竹山鎮', lat: 23.7594, lon: 120.6633 },
  { id: 'tw-nantou-jiji', name: '南投縣集集鎮', countryCode: 'TW', county: '南投縣', township: '集集鎮', lat: 23.8302, lon: 120.7784 },
  { id: 'tw-nantou-mingjian', name: '南投縣名間鄉', countryCode: 'TW', county: '南投縣', township: '名間鄉', lat: 23.8401, lon: 120.6949 },
  { id: 'tw-nantou-lugu', name: '南投縣鹿谷鄉', countryCode: 'TW', county: '南投縣', township: '鹿谷鄉', lat: 23.7474, lon: 120.7454 },
  { id: 'tw-nantou-zhongliao', name: '南投縣中寮鄉', countryCode: 'TW', county: '南投縣', township: '中寮鄉', lat: 23.8807, lon: 120.758 },
  { id: 'tw-nantou-yuchi', name: '南投縣魚池鄉', countryCode: 'TW', county: '南投縣', township: '魚池鄉', lat: 23.8975, lon: 120.9275 },
  { id: 'tw-nantou-guoxing', name: '南投縣國姓鄉', countryCode: 'TW', county: '南投縣', township: '國姓鄉', lat: 24.0419, lon: 120.8493 },
  { id: 'tw-nantou-shuili', name: '南投縣水里鄉', countryCode: 'TW', county: '南投縣', township: '水里鄉', lat: 23.8131, lon: 120.8478 },
  { id: 'tw-nantou-xinyi', name: '南投縣信義鄉', countryCode: 'TW', county: '南投縣', township: '信義鄉', lat: 23.6986, lon: 120.8464 },
  { id: 'tw-nantou-renai', name: '南投縣仁愛鄉', countryCode: 'TW', county: '南投縣', township: '仁愛鄉', lat: 24.0232, lon: 121.1241 },
  // 雲林縣 (20)
  { id: 'tw-yunlin-douliu', name: '雲林縣斗六市', countryCode: 'TW', county: '雲林縣', township: '斗六市', lat: 23.6988, lon: 120.5189 },
  { id: 'tw-yunlin-dounan', name: '雲林縣斗南鎮', countryCode: 'TW', county: '雲林縣', township: '斗南鎮', lat: 23.6817, lon: 120.4695 },
  { id: 'tw-yunlin-huwei', name: '雲林縣虎尾鎮', countryCode: 'TW', county: '雲林縣', township: '虎尾鎮', lat: 23.71, lon: 120.4372 },
  { id: 'tw-yunlin-xiluo', name: '雲林縣西螺鎮', countryCode: 'TW', county: '雲林縣', township: '西螺鎮', lat: 23.7995, lon: 120.4575 },
  { id: 'tw-yunlin-tuku', name: '雲林縣土庫鎮', countryCode: 'TW', county: '雲林縣', township: '土庫鎮', lat: 23.6796, lon: 120.3843 },
  { id: 'tw-yunlin-beigang', name: '雲林縣北港鎮', countryCode: 'TW', county: '雲林縣', township: '北港鎮', lat: 23.5777, lon: 120.2943 },
  { id: 'tw-yunlin-gukeng', name: '雲林縣古坑鄉', countryCode: 'TW', county: '雲林縣', township: '古坑鄉', lat: 23.6446, lon: 120.5539 },
  { id: 'tw-yunlin-dapi', name: '雲林縣大埤鄉', countryCode: 'TW', county: '雲林縣', township: '大埤鄉', lat: 23.6475, lon: 120.4232 },
  { id: 'tw-yunlin-citong', name: '雲林縣莿桐鄉', countryCode: 'TW', county: '雲林縣', township: '莿桐鄉', lat: 23.7628, lon: 120.4943 },
  { id: 'tw-yunlin-linnei', name: '雲林縣林內鄉', countryCode: 'TW', county: '雲林縣', township: '林內鄉', lat: 23.7579, lon: 120.6047 },
  { id: 'tw-yunlin-erlun', name: '雲林縣二崙鄉', countryCode: 'TW', county: '雲林縣', township: '二崙鄉', lat: 23.7729, lon: 120.4047 },
  { id: 'tw-yunlin-lunbei', name: '雲林縣崙背鄉', countryCode: 'TW', county: '雲林縣', township: '崙背鄉', lat: 23.7642, lon: 120.351 },
  { id: 'tw-yunlin-mailiao', name: '雲林縣麥寮鄉', countryCode: 'TW', county: '雲林縣', township: '麥寮鄉', lat: 23.7556, lon: 120.2435 },
  { id: 'tw-yunlin-dongshi', name: '雲林縣東勢鄉', countryCode: 'TW', county: '雲林縣', township: '東勢鄉', lat: 23.6768, lon: 120.2445 },
  { id: 'tw-yunlin-baozhong', name: '雲林縣褒忠鄉', countryCode: 'TW', county: '雲林縣', township: '褒忠鄉', lat: 23.6928, lon: 120.2953 },
  { id: 'tw-yunlin-taixi', name: '雲林縣臺西鄉', countryCode: 'TW', county: '雲林縣', township: '臺西鄉', lat: 23.7022, lon: 120.1887 },
  { id: 'tw-yunlin-yuanchang', name: '雲林縣元長鄉', countryCode: 'TW', county: '雲林縣', township: '元長鄉', lat: 23.6514, lon: 120.307 },
  { id: 'tw-yunlin-sihu', name: '雲林縣四湖鄉', countryCode: 'TW', county: '雲林縣', township: '四湖鄉', lat: 23.6399, lon: 120.2163 },
  { id: 'tw-yunlin-kouhu', name: '雲林縣口湖鄉', countryCode: 'TW', county: '雲林縣', township: '口湖鄉', lat: 23.5842, lon: 120.1773 },
  { id: 'tw-yunlin-shuilin', name: '雲林縣水林鄉', countryCode: 'TW', county: '雲林縣', township: '水林鄉', lat: 23.5746, lon: 120.238 },
  // 嘉義市 (2)
  { id: 'tw-chiayi-city-east', name: '嘉義市東區', countryCode: 'TW', county: '嘉義市', township: '東區', lat: 23.4804, lon: 120.4454 },
  { id: 'tw-chiayi-city-west', name: '嘉義市西區', countryCode: 'TW', county: '嘉義市', township: '西區', lat: 23.4663, lon: 120.4273 },
  // 嘉義縣 (18)
  { id: 'tw-chiayi-county-taibao', name: '嘉義縣太保市', countryCode: 'TW', county: '嘉義縣', township: '太保市', lat: 23.4602, lon: 120.324 },
  { id: 'tw-chiayi-county-puzi', name: '嘉義縣朴子市', countryCode: 'TW', county: '嘉義縣', township: '朴子市', lat: 23.4599, lon: 120.2378 },
  { id: 'tw-chiayi-county-budai', name: '嘉義縣布袋鎮', countryCode: 'TW', county: '嘉義縣', township: '布袋鎮', lat: 23.3798, lon: 120.1588 },
  { id: 'tw-chiayi-county-dalin', name: '嘉義縣大林鎮', countryCode: 'TW', county: '嘉義縣', township: '大林鎮', lat: 23.6057, lon: 120.463 },
  { id: 'tw-chiayi-county-minxiong', name: '嘉義縣民雄鄉', countryCode: 'TW', county: '嘉義縣', township: '民雄鄉', lat: 23.5532, lon: 120.4204 },
  { id: 'tw-chiayi-county-xikou', name: '嘉義縣溪口鄉', countryCode: 'TW', county: '嘉義縣', township: '溪口鄉', lat: 23.6043, lon: 120.3842 },
  { id: 'tw-chiayi-county-xingang', name: '嘉義縣新港鄉', countryCode: 'TW', county: '嘉義縣', township: '新港鄉', lat: 23.5538, lon: 120.3393 },
  { id: 'tw-chiayi-county-liujiao', name: '嘉義縣六腳鄉', countryCode: 'TW', county: '嘉義縣', township: '六腳鄉', lat: 23.4949, lon: 120.2836 },
  { id: 'tw-chiayi-county-dongshi', name: '嘉義縣東石鄉', countryCode: 'TW', county: '嘉義縣', township: '東石鄉', lat: 23.4605, lon: 120.1456 },
  { id: 'tw-chiayi-county-yizhu', name: '嘉義縣義竹鄉', countryCode: 'TW', county: '嘉義縣', township: '義竹鄉', lat: 23.338, lon: 120.2352 },
  { id: 'tw-chiayi-county-lucao', name: '嘉義縣鹿草鄉', countryCode: 'TW', county: '嘉義縣', township: '鹿草鄉', lat: 23.4131, lon: 120.3001 },
  { id: 'tw-chiayi-county-shuishang', name: '嘉義縣水上鄉', countryCode: 'TW', county: '嘉義縣', township: '水上鄉', lat: 23.4302, lon: 120.3901 },
  { id: 'tw-chiayi-county-zhongpu', name: '嘉義縣中埔鄉', countryCode: 'TW', county: '嘉義縣', township: '中埔鄉', lat: 23.4268, lon: 120.5148 },
  { id: 'tw-chiayi-county-zhuqi', name: '嘉義縣竹崎鄉', countryCode: 'TW', county: '嘉義縣', township: '竹崎鄉', lat: 23.5247, lon: 120.5433 },
  { id: 'tw-chiayi-county-meishan', name: '嘉義縣梅山鄉', countryCode: 'TW', county: '嘉義縣', township: '梅山鄉', lat: 23.5867, lon: 120.5476 },
  { id: 'tw-chiayi-county-fanlu', name: '嘉義縣番路鄉', countryCode: 'TW', county: '嘉義縣', township: '番路鄉', lat: 23.4663, lon: 120.546 },
  { id: 'tw-chiayi-county-dapu', name: '嘉義縣大埔鄉', countryCode: 'TW', county: '嘉義縣', township: '大埔鄉', lat: 23.2966, lon: 120.5856 },
  { id: 'tw-chiayi-county-alishan', name: '嘉義縣阿里山鄉', countryCode: 'TW', county: '嘉義縣', township: '阿里山鄉', lat: 23.4732, lon: 120.7053 },
  // 臺南市 (37)
  { id: 'tw-tainan-xinying', name: '臺南市新營區', countryCode: 'TW', county: '臺南市', township: '新營區', lat: 23.3118, lon: 120.3084 },
  { id: 'tw-tainan-yanshui', name: '臺南市鹽水區', countryCode: 'TW', county: '臺南市', township: '鹽水區', lat: 23.3218, lon: 120.2581 },
  { id: 'tw-tainan-baihe', name: '臺南市白河區', countryCode: 'TW', county: '臺南市', township: '白河區', lat: 23.3531, lon: 120.4075 },
  { id: 'tw-tainan-liuying', name: '臺南市柳營區', countryCode: 'TW', county: '臺南市', township: '柳營區', lat: 23.2803, lon: 120.3037 },
  { id: 'tw-tainan-houbi', name: '臺南市後壁區', countryCode: 'TW', county: '臺南市', township: '後壁區', lat: 23.3678, lon: 120.3532 },
  { id: 'tw-tainan-dongshan', name: '臺南市東山區', countryCode: 'TW', county: '臺南市', township: '東山區', lat: 23.3279, lon: 120.3964 },
  { id: 'tw-tainan-madou', name: '臺南市麻豆區', countryCode: 'TW', county: '臺南市', township: '麻豆區', lat: 23.1867, lon: 120.2504 },
  { id: 'tw-tainan-xiaying', name: '臺南市下營區', countryCode: 'TW', county: '臺南市', township: '下營區', lat: 23.2374, lon: 120.2562 },
  { id: 'tw-tainan-liujia', name: '臺南市六甲區', countryCode: 'TW', county: '臺南市', township: '六甲區', lat: 23.2335, lon: 120.3394 },
  { id: 'tw-tainan-guantian', name: '臺南市官田區', countryCode: 'TW', county: '臺南市', township: '官田區', lat: 23.195, lon: 120.3072 },
  { id: 'tw-tainan-danei', name: '臺南市大內區', countryCode: 'TW', county: '臺南市', township: '大內區', lat: 23.1207, lon: 120.3489 },
  { id: 'tw-tainan-jiali', name: '臺南市佳里區', countryCode: 'TW', county: '臺南市', township: '佳里區', lat: 23.167, lon: 120.169 },
  { id: 'tw-tainan-xuejia', name: '臺南市學甲區', countryCode: 'TW', county: '臺南市', township: '學甲區', lat: 23.2322, lon: 120.1742 },
  { id: 'tw-tainan-xigang', name: '臺南市西港區', countryCode: 'TW', county: '臺南市', township: '西港區', lat: 23.1247, lon: 120.1954 },
  { id: 'tw-tainan-qigu', name: '臺南市七股區', countryCode: 'TW', county: '臺南市', township: '七股區', lat: 23.1425, lon: 120.1313 },
  { id: 'tw-tainan-jiangjun', name: '臺南市將軍區', countryCode: 'TW', county: '臺南市', township: '將軍區', lat: 23.2006, lon: 120.1506 },
  { id: 'tw-tainan-beimen', name: '臺南市北門區', countryCode: 'TW', county: '臺南市', township: '北門區', lat: 23.2695, lon: 120.1173 },
  { id: 'tw-tainan-xinhua', name: '臺南市新化區', countryCode: 'TW', county: '臺南市', township: '新化區', lat: 23.0403, lon: 120.3028 },
  { id: 'tw-tainan-shanhua', name: '臺南市善化區', countryCode: 'TW', county: '臺南市', township: '善化區', lat: 23.1341, lon: 120.2886 },
  { id: 'tw-tainan-xinshi', name: '臺南市新市區', countryCode: 'TW', county: '臺南市', township: '新市區', lat: 23.0807, lon: 120.287 },
  { id: 'tw-tainan-anding', name: '臺南市安定區', countryCode: 'TW', county: '臺南市', township: '安定區', lat: 23.1233, lon: 120.2289 },
  { id: 'tw-tainan-shanshang', name: '臺南市山上區', countryCode: 'TW', county: '臺南市', township: '山上區', lat: 23.1053, lon: 120.3445 },
  { id: 'tw-tainan-yujing', name: '臺南市玉井區', countryCode: 'TW', county: '臺南市', township: '玉井區', lat: 23.1255, lon: 120.452 },
  { id: 'tw-tainan-nanxi', name: '臺南市楠西區', countryCode: 'TW', county: '臺南市', township: '楠西區', lat: 23.1759, lon: 120.4783 },
  { id: 'tw-tainan-nanhua', name: '臺南市南化區', countryCode: 'TW', county: '臺南市', township: '南化區', lat: 23.0448, lon: 120.4697 },
  { id: 'tw-tainan-zuozhen', name: '臺南市左鎮區', countryCode: 'TW', county: '臺南市', township: '左鎮區', lat: 23.0587, lon: 120.4007 },
  { id: 'tw-tainan-rende', name: '臺南市仁德區', countryCode: 'TW', county: '臺南市', township: '仁德區', lat: 22.9742, lon: 120.2436 },
  { id: 'tw-tainan-guiren', name: '臺南市歸仁區', countryCode: 'TW', county: '臺南市', township: '歸仁區', lat: 22.9688, lon: 120.2858 },
  { id: 'tw-tainan-guanmiao', name: '臺南市關廟區', countryCode: 'TW', county: '臺南市', township: '關廟區', lat: 22.9646, lon: 120.3197 },
  { id: 'tw-tainan-longqi', name: '臺南市龍崎區', countryCode: 'TW', county: '臺南市', township: '龍崎區', lat: 22.9652, lon: 120.3567 },
  { id: 'tw-tainan-yongkang', name: '臺南市永康區', countryCode: 'TW', county: '臺南市', township: '永康區', lat: 23.0279, lon: 120.2489 },
  { id: 'tw-tainan-east', name: '臺南市東區', countryCode: 'TW', county: '臺南市', township: '東區', lat: 22.982, lon: 120.2159 },
  { id: 'tw-tainan-south', name: '臺南市南區', countryCode: 'TW', county: '臺南市', township: '南區', lat: 22.9629, lon: 120.1806 },
  { id: 'tw-tainan-north', name: '臺南市北區', countryCode: 'TW', county: '臺南市', township: '北區', lat: 23.0014, lon: 120.1948 },
  { id: 'tw-tainan-annan', name: '臺南市安南區', countryCode: 'TW', county: '臺南市', township: '安南區', lat: 23.049, lon: 120.1766 },
  { id: 'tw-tainan-anping', name: '臺南市安平區', countryCode: 'TW', county: '臺南市', township: '安平區', lat: 22.9964, lon: 120.1604 },
  { id: 'tw-tainan-west-central', name: '臺南市中西區', countryCode: 'TW', county: '臺南市', township: '中西區', lat: 22.994, lon: 120.1976 },
  // 高雄市 (38)
  { id: 'tw-kaohsiung-yancheng', name: '高雄市鹽埕區', countryCode: 'TW', county: '高雄市', township: '鹽埕區', lat: 22.6265, lon: 120.2787 },
  { id: 'tw-kaohsiung-gushan', name: '高雄市鼓山區', countryCode: 'TW', county: '高雄市', township: '鼓山區', lat: 22.6386, lon: 120.273 },
  { id: 'tw-kaohsiung-zuoying', name: '高雄市左營區', countryCode: 'TW', county: '高雄市', township: '左營區', lat: 22.6916, lon: 120.287 },
  { id: 'tw-kaohsiung-nanzi', name: '高雄市楠梓區', countryCode: 'TW', county: '高雄市', township: '楠梓區', lat: 22.7303, lon: 120.3183 },
  { id: 'tw-kaohsiung-sanmin', name: '高雄市三民區', countryCode: 'TW', county: '高雄市', township: '三民區', lat: 22.6494, lon: 120.2917 },
  { id: 'tw-kaohsiung-xinxing', name: '高雄市新興區', countryCode: 'TW', county: '高雄市', township: '新興區', lat: 22.6328, lon: 120.3019 },
  { id: 'tw-kaohsiung-qianjin', name: '高雄市前金區', countryCode: 'TW', county: '高雄市', township: '前金區', lat: 22.6292, lon: 120.2861 },
  { id: 'tw-kaohsiung-lingya', name: '高雄市苓雅區', countryCode: 'TW', county: '高雄市', township: '苓雅區', lat: 22.6235, lon: 120.3041 },
  { id: 'tw-kaohsiung-qianzhen', name: '高雄市前鎮區', countryCode: 'TW', county: '高雄市', township: '前鎮區', lat: 22.5883, lon: 120.3102 },
  { id: 'tw-kaohsiung-qijin', name: '高雄市旗津區', countryCode: 'TW', county: '高雄市', township: '旗津區', lat: 22.6127, lon: 120.2599 },
  { id: 'tw-kaohsiung-xiaogang', name: '高雄市小港區', countryCode: 'TW', county: '高雄市', township: '小港區', lat: 22.5672, lon: 120.3301 },
  { id: 'tw-kaohsiung-fengshan', name: '高雄市鳳山區', countryCode: 'TW', county: '高雄市', township: '鳳山區', lat: 22.6289, lon: 120.3543 },
  { id: 'tw-kaohsiung-linyuan', name: '高雄市林園區', countryCode: 'TW', county: '高雄市', township: '林園區', lat: 22.5097, lon: 120.3867 },
  { id: 'tw-kaohsiung-daliao', name: '高雄市大寮區', countryCode: 'TW', county: '高雄市', township: '大寮區', lat: 22.6071, lon: 120.3874 },
  { id: 'tw-kaohsiung-dashu', name: '高雄市大樹區', countryCode: 'TW', county: '高雄市', township: '大樹區', lat: 22.6951, lon: 120.425 },
  { id: 'tw-kaohsiung-dashe', name: '高雄市大社區', countryCode: 'TW', county: '高雄市', township: '大社區', lat: 22.7318, lon: 120.3386 },
  { id: 'tw-kaohsiung-renwu', name: '高雄市仁武區', countryCode: 'TW', county: '高雄市', township: '仁武區', lat: 22.7031, lon: 120.3396 },
  { id: 'tw-kaohsiung-niaosong', name: '高雄市鳥松區', countryCode: 'TW', county: '高雄市', township: '鳥松區', lat: 22.6616, lon: 120.3563 },
  { id: 'tw-kaohsiung-gangshan', name: '高雄市岡山區', countryCode: 'TW', county: '高雄市', township: '岡山區', lat: 22.7991, lon: 120.2869 },
  { id: 'tw-kaohsiung-qiaotou', name: '高雄市橋頭區', countryCode: 'TW', county: '高雄市', township: '橋頭區', lat: 22.7593, lon: 120.2977 },
  { id: 'tw-kaohsiung-yanchao', name: '高雄市燕巢區', countryCode: 'TW', county: '高雄市', township: '燕巢區', lat: 22.7951, lon: 120.354 },
  { id: 'tw-kaohsiung-tianliao', name: '高雄市田寮區', countryCode: 'TW', county: '高雄市', township: '田寮區', lat: 22.8716, lon: 120.3513 },
  { id: 'tw-kaohsiung-alian', name: '高雄市阿蓮區', countryCode: 'TW', county: '高雄市', township: '阿蓮區', lat: 22.8849, lon: 120.3192 },
  { id: 'tw-kaohsiung-luzhu', name: '高雄市路竹區', countryCode: 'TW', county: '高雄市', township: '路竹區', lat: 22.8564, lon: 120.2512 },
  { id: 'tw-kaohsiung-hunei', name: '高雄市湖內區', countryCode: 'TW', county: '高雄市', township: '湖內區', lat: 22.9101, lon: 120.2036 },
  { id: 'tw-kaohsiung-qieding', name: '高雄市茄萣區', countryCode: 'TW', county: '高雄市', township: '茄萣區', lat: 22.9085, lon: 120.1744 },
  { id: 'tw-kaohsiung-yongan', name: '高雄市永安區', countryCode: 'TW', county: '高雄市', township: '永安區', lat: 22.82, lon: 120.2162 },
  { id: 'tw-kaohsiung-mituo', name: '高雄市彌陀區', countryCode: 'TW', county: '高雄市', township: '彌陀區', lat: 22.7832, lon: 120.2426 },
  { id: 'tw-kaohsiung-ziguan', name: '高雄市梓官區', countryCode: 'TW', county: '高雄市', township: '梓官區', lat: 22.7625, lon: 120.2592 },
  { id: 'tw-kaohsiung-qishan', name: '高雄市旗山區', countryCode: 'TW', county: '高雄市', township: '旗山區', lat: 22.8904, lon: 120.4754 },
  { id: 'tw-kaohsiung-meinong', name: '高雄市美濃區', countryCode: 'TW', county: '高雄市', township: '美濃區', lat: 22.8965, lon: 120.5338 },
  { id: 'tw-kaohsiung-liugui', name: '高雄市六龜區', countryCode: 'TW', county: '高雄市', township: '六龜區', lat: 23.0002, lon: 120.6246 },
  { id: 'tw-kaohsiung-jiaxian', name: '高雄市甲仙區', countryCode: 'TW', county: '高雄市', township: '甲仙區', lat: 23.0858, lon: 120.5798 },
  { id: 'tw-kaohsiung-shanlin', name: '高雄市杉林區', countryCode: 'TW', county: '高雄市', township: '杉林區', lat: 22.9735, lon: 120.5319 },
  { id: 'tw-kaohsiung-neimen', name: '高雄市內門區', countryCode: 'TW', county: '高雄市', township: '內門區', lat: 22.9446, lon: 120.4546 },
  { id: 'tw-kaohsiung-maolin', name: '高雄市茂林區', countryCode: 'TW', county: '高雄市', township: '茂林區', lat: 22.8881, lon: 120.6556 },
  { id: 'tw-kaohsiung-taoyuan', name: '高雄市桃源區', countryCode: 'TW', county: '高雄市', township: '桃源區', lat: 23.161, lon: 120.7561 },
  { id: 'tw-kaohsiung-namaxia', name: '高雄市那瑪夏區', countryCode: 'TW', county: '高雄市', township: '那瑪夏區', lat: 23.24, lon: 120.6887 },
  // 屏東縣 (33)
  { id: 'tw-pingtung-pingtung', name: '屏東縣屏東市', countryCode: 'TW', county: '屏東縣', township: '屏東市', lat: 22.6642, lon: 120.4834 },
  { id: 'tw-pingtung-chaozhou', name: '屏東縣潮州鎮', countryCode: 'TW', county: '屏東縣', township: '潮州鎮', lat: 22.5516, lon: 120.5349 },
  { id: 'tw-pingtung-donggang', name: '屏東縣東港鎮', countryCode: 'TW', county: '屏東縣', township: '東港鎮', lat: 22.4684, lon: 120.4462 },
  { id: 'tw-pingtung-hengchun', name: '屏東縣恆春鎮', countryCode: 'TW', county: '屏東縣', township: '恆春鎮', lat: 22.0056, lon: 120.7393 },
  { id: 'tw-pingtung-wandan', name: '屏東縣萬丹鄉', countryCode: 'TW', county: '屏東縣', township: '萬丹鄉', lat: 22.5913, lon: 120.4771 },
  { id: 'tw-pingtung-changzhi', name: '屏東縣長治鄉', countryCode: 'TW', county: '屏東縣', township: '長治鄉', lat: 22.6783, lon: 120.5192 },
  { id: 'tw-pingtung-linluo', name: '屏東縣麟洛鄉', countryCode: 'TW', county: '屏東縣', township: '麟洛鄉', lat: 22.6523, lon: 120.519 },
  { id: 'tw-pingtung-jiuru', name: '屏東縣九如鄉', countryCode: 'TW', county: '屏東縣', township: '九如鄉', lat: 22.742, lon: 120.4823 },
  { id: 'tw-pingtung-ligang', name: '屏東縣里港鄉', countryCode: 'TW', county: '屏東縣', township: '里港鄉', lat: 22.7809, lon: 120.4864 },
  { id: 'tw-pingtung-yanpu', name: '屏東縣鹽埔鄉', countryCode: 'TW', county: '屏東縣', township: '鹽埔鄉', lat: 22.7562, lon: 120.5646 },
  { id: 'tw-pingtung-gaoshu', name: '屏東縣高樹鄉', countryCode: 'TW', county: '屏東縣', township: '高樹鄉', lat: 22.8283, lon: 120.5923 },
  { id: 'tw-pingtung-wanluan', name: '屏東縣萬巒鄉', countryCode: 'TW', county: '屏東縣', township: '萬巒鄉', lat: 22.5745, lon: 120.5597 },
  { id: 'tw-pingtung-neipu', name: '屏東縣內埔鄉', countryCode: 'TW', county: '屏東縣', township: '內埔鄉', lat: 22.6138, lon: 120.5587 },
  { id: 'tw-pingtung-zhutian', name: '屏東縣竹田鄉', countryCode: 'TW', county: '屏東縣', township: '竹田鄉', lat: 22.5865, lon: 120.536 },
  { id: 'tw-pingtung-xinpi', name: '屏東縣新埤鄉', countryCode: 'TW', county: '屏東縣', township: '新埤鄉', lat: 22.472, lon: 120.5418 },
  { id: 'tw-pingtung-fangliao', name: '屏東縣枋寮鄉', countryCode: 'TW', county: '屏東縣', township: '枋寮鄉', lat: 22.3673, lon: 120.5854 },
  { id: 'tw-pingtung-xinyuan', name: '屏東縣新園鄉', countryCode: 'TW', county: '屏東縣', township: '新園鄉', lat: 22.5456, lon: 120.4535 },
  { id: 'tw-pingtung-kanding', name: '屏東縣崁頂鄉', countryCode: 'TW', county: '屏東縣', township: '崁頂鄉', lat: 22.5165, lon: 120.5061 },
  { id: 'tw-pingtung-linbian', name: '屏東縣林邊鄉', countryCode: 'TW', county: '屏東縣', township: '林邊鄉', lat: 22.4367, lon: 120.5063 },
  { id: 'tw-pingtung-nanzhou', name: '屏東縣南州鄉', countryCode: 'TW', county: '屏東縣', township: '南州鄉', lat: 22.4922, lon: 120.5017 },
  { id: 'tw-pingtung-jiadong', name: '屏東縣佳冬鄉', countryCode: 'TW', county: '屏東縣', township: '佳冬鄉', lat: 22.421, lon: 120.5444 },
  { id: 'tw-pingtung-liuqiu', name: '屏東縣琉球鄉', countryCode: 'TW', county: '屏東縣', township: '琉球鄉', lat: 22.3548, lon: 120.3742 },
  { id: 'tw-pingtung-checheng', name: '屏東縣車城鄉', countryCode: 'TW', county: '屏東縣', township: '車城鄉', lat: 22.0755, lon: 120.7062 },
  { id: 'tw-pingtung-manzhou', name: '屏東縣滿州鄉', countryCode: 'TW', county: '屏東縣', township: '滿州鄉', lat: 22.0226, lon: 120.8306 },
  { id: 'tw-pingtung-fangshan', name: '屏東縣枋山鄉', countryCode: 'TW', county: '屏東縣', township: '枋山鄉', lat: 22.2658, lon: 120.6444 },
  { id: 'tw-pingtung-sandimen', name: '屏東縣三地門鄉', countryCode: 'TW', county: '屏東縣', township: '三地門鄉', lat: 22.7294, lon: 120.6782 },
  { id: 'tw-pingtung-wutai', name: '屏東縣霧臺鄉', countryCode: 'TW', county: '屏東縣', township: '霧臺鄉', lat: 22.7508, lon: 120.671 },
  { id: 'tw-pingtung-majia', name: '屏東縣瑪家鄉', countryCode: 'TW', county: '屏東縣', township: '瑪家鄉', lat: 22.7103, lon: 120.6413 },
  { id: 'tw-pingtung-taiwu', name: '屏東縣泰武鄉', countryCode: 'TW', county: '屏東縣', township: '泰武鄉', lat: 22.5936, lon: 120.6238 },
  { id: 'tw-pingtung-laiyi', name: '屏東縣來義鄉', countryCode: 'TW', county: '屏東縣', township: '來義鄉', lat: 22.5279, lon: 120.6235 },
  { id: 'tw-pingtung-chunri', name: '屏東縣春日鄉', countryCode: 'TW', county: '屏東縣', township: '春日鄉', lat: 22.3727, lon: 120.621 },
  { id: 'tw-pingtung-shizi', name: '屏東縣獅子鄉', countryCode: 'TW', county: '屏東縣', township: '獅子鄉', lat: 22.2035, lon: 120.6974 },
  { id: 'tw-pingtung-mudan', name: '屏東縣牡丹鄉', countryCode: 'TW', county: '屏東縣', township: '牡丹鄉', lat: 22.1281, lon: 120.7662 },
  // 宜蘭縣 (12)
  { id: 'tw-yilan-yilan', name: '宜蘭縣宜蘭市', countryCode: 'TW', county: '宜蘭縣', township: '宜蘭市', lat: 24.7537, lon: 121.7451 },
  { id: 'tw-yilan-luodong', name: '宜蘭縣羅東鎮', countryCode: 'TW', county: '宜蘭縣', township: '羅東鎮', lat: 24.6787, lon: 121.7588 },
  { id: 'tw-yilan-suao', name: '宜蘭縣蘇澳鎮', countryCode: 'TW', county: '宜蘭縣', township: '蘇澳鎮', lat: 24.5962, lon: 121.8338 },
  { id: 'tw-yilan-toucheng', name: '宜蘭縣頭城鎮', countryCode: 'TW', county: '宜蘭縣', township: '頭城鎮', lat: 24.8611, lon: 121.8153 },
  { id: 'tw-yilan-jiaoxi', name: '宜蘭縣礁溪鄉', countryCode: 'TW', county: '宜蘭縣', township: '礁溪鄉', lat: 24.8253, lon: 121.7632 },
  { id: 'tw-yilan-zhuangwei', name: '宜蘭縣壯圍鄉', countryCode: 'TW', county: '宜蘭縣', township: '壯圍鄉', lat: 24.7487, lon: 121.7774 },
  { id: 'tw-yilan-yuanshan', name: '宜蘭縣員山鄉', countryCode: 'TW', county: '宜蘭縣', township: '員山鄉', lat: 24.7453, lon: 121.7151 },
  { id: 'tw-yilan-dongshan', name: '宜蘭縣冬山鄉', countryCode: 'TW', county: '宜蘭縣', township: '冬山鄉', lat: 24.6363, lon: 121.784 },
  { id: 'tw-yilan-wujie', name: '宜蘭縣五結鄉', countryCode: 'TW', county: '宜蘭縣', township: '五結鄉', lat: 24.6866, lon: 121.7901 },
  { id: 'tw-yilan-sanxing', name: '宜蘭縣三星鄉', countryCode: 'TW', county: '宜蘭縣', township: '三星鄉', lat: 24.6674, lon: 121.6457 },
  { id: 'tw-yilan-datong', name: '宜蘭縣大同鄉', countryCode: 'TW', county: '宜蘭縣', township: '大同鄉', lat: 24.679, lon: 121.6011 },
  { id: 'tw-yilan-nanao', name: '宜蘭縣南澳鄉', countryCode: 'TW', county: '宜蘭縣', township: '南澳鄉', lat: 24.4679, lon: 121.7959 },
  // 花蓮縣 (13)
  { id: 'tw-hualien-hualien', name: '花蓮縣花蓮市', countryCode: 'TW', county: '花蓮縣', township: '花蓮市', lat: 23.9839, lon: 121.5986 },
  { id: 'tw-hualien-fenglin', name: '花蓮縣鳳林鎮', countryCode: 'TW', county: '花蓮縣', township: '鳳林鎮', lat: 23.7465, lon: 121.4437 },
  { id: 'tw-hualien-yuli', name: '花蓮縣玉里鎮', countryCode: 'TW', county: '花蓮縣', township: '玉里鎮', lat: 23.3373, lon: 121.3072 },
  { id: 'tw-hualien-xincheng', name: '花蓮縣新城鄉', countryCode: 'TW', county: '花蓮縣', township: '新城鄉', lat: 24.0413, lon: 121.5962 },
  { id: 'tw-hualien-jian', name: '花蓮縣吉安鄉', countryCode: 'TW', county: '花蓮縣', township: '吉安鄉', lat: 23.9748, lon: 121.5555 },
  { id: 'tw-hualien-shoufeng', name: '花蓮縣壽豐鄉', countryCode: 'TW', county: '花蓮縣', township: '壽豐鄉', lat: 23.872, lon: 121.5007 },
  { id: 'tw-hualien-guangfu', name: '花蓮縣光復鄉', countryCode: 'TW', county: '花蓮縣', township: '光復鄉', lat: 23.6711, lon: 121.4151 },
  { id: 'tw-hualien-fengbin', name: '花蓮縣豐濱鄉', countryCode: 'TW', county: '花蓮縣', township: '豐濱鄉', lat: 23.6031, lon: 121.513 },
  { id: 'tw-hualien-ruisui', name: '花蓮縣瑞穗鄉', countryCode: 'TW', county: '花蓮縣', township: '瑞穗鄉', lat: 23.4985, lon: 121.3679 },
  { id: 'tw-hualien-fuli', name: '花蓮縣富里鄉', countryCode: 'TW', county: '花蓮縣', township: '富里鄉', lat: 23.1812, lon: 121.2421 },
  { id: 'tw-hualien-xiulin', name: '花蓮縣秀林鄉', countryCode: 'TW', county: '花蓮縣', township: '秀林鄉', lat: 24.1206, lon: 121.6167 },
  { id: 'tw-hualien-wanrong', name: '花蓮縣萬榮鄉', countryCode: 'TW', county: '花蓮縣', township: '萬榮鄉', lat: 23.7166, lon: 121.4028 },
  { id: 'tw-hualien-zhuoxi', name: '花蓮縣卓溪鄉', countryCode: 'TW', county: '花蓮縣', township: '卓溪鄉', lat: 23.3483, lon: 121.2953 },
  // 臺東縣 (16)
  { id: 'tw-taitung-taitung', name: '臺東縣臺東市', countryCode: 'TW', county: '臺東縣', township: '臺東市', lat: 22.7565, lon: 121.1387 },
  { id: 'tw-taitung-chenggong', name: '臺東縣成功鎮', countryCode: 'TW', county: '臺東縣', township: '成功鎮', lat: 23.102, lon: 121.3716 },
  { id: 'tw-taitung-guanshan', name: '臺東縣關山鎮', countryCode: 'TW', county: '臺東縣', township: '關山鎮', lat: 23.0492, lon: 121.155 },
  { id: 'tw-taitung-beinan', name: '臺東縣卑南鄉', countryCode: 'TW', county: '臺東縣', township: '卑南鄉', lat: 22.7843, lon: 121.079 },
  { id: 'tw-taitung-luye', name: '臺東縣鹿野鄉', countryCode: 'TW', county: '臺東縣', township: '鹿野鄉', lat: 22.9416, lon: 121.1436 },
  { id: 'tw-taitung-chishang', name: '臺東縣池上鄉', countryCode: 'TW', county: '臺東縣', township: '池上鄉', lat: 23.124, lon: 121.207 },
  { id: 'tw-taitung-donghe', name: '臺東縣東河鄉', countryCode: 'TW', county: '臺東縣', township: '東河鄉', lat: 22.9705, lon: 121.2946 },
  { id: 'tw-taitung-changbin', name: '臺東縣長濱鄉', countryCode: 'TW', county: '臺東縣', township: '長濱鄉', lat: 23.3168, lon: 121.4433 },
  { id: 'tw-taitung-taimali', name: '臺東縣太麻里鄉', countryCode: 'TW', county: '臺東縣', township: '太麻里鄉', lat: 22.6173, lon: 120.9996 },
  { id: 'tw-taitung-dawu', name: '臺東縣大武鄉', countryCode: 'TW', county: '臺東縣', township: '大武鄉', lat: 22.3423, lon: 120.882 },
  { id: 'tw-taitung-ludao', name: '臺東縣綠島鄉', countryCode: 'TW', county: '臺東縣', township: '綠島鄉', lat: 22.6707, lon: 121.4605 },
  { id: 'tw-taitung-haiduan', name: '臺東縣海端鄉', countryCode: 'TW', county: '臺東縣', township: '海端鄉', lat: 23.1038, lon: 121.1686 },
  { id: 'tw-taitung-yanping', name: '臺東縣延平鄉', countryCode: 'TW', county: '臺東縣', township: '延平鄉', lat: 22.9041, lon: 121.0776 },
  { id: 'tw-taitung-jinfeng', name: '臺東縣金峰鄉', countryCode: 'TW', county: '臺東縣', township: '金峰鄉', lat: 22.5965, lon: 120.9528 },
  { id: 'tw-taitung-daren', name: '臺東縣達仁鄉', countryCode: 'TW', county: '臺東縣', township: '達仁鄉', lat: 22.2986, lon: 120.8749 },
  { id: 'tw-taitung-lanyu', name: '臺東縣蘭嶼鄉', countryCode: 'TW', county: '臺東縣', township: '蘭嶼鄉', lat: 22.0247, lon: 121.5578 },
  // 澎湖縣 (6)
  { id: 'tw-penghu-magong', name: '澎湖縣馬公市', countryCode: 'TW', county: '澎湖縣', township: '馬公市', lat: 23.5676, lon: 119.5707 },
  { id: 'tw-penghu-huxi', name: '澎湖縣湖西鄉', countryCode: 'TW', county: '澎湖縣', township: '湖西鄉', lat: 23.5854, lon: 119.6446 },
  { id: 'tw-penghu-baisha', name: '澎湖縣白沙鄉', countryCode: 'TW', county: '澎湖縣', township: '白沙鄉', lat: 23.6682, lon: 119.5905 },
  { id: 'tw-penghu-xiyu', name: '澎湖縣西嶼鄉', countryCode: 'TW', county: '澎湖縣', township: '西嶼鄉', lat: 23.6027, lon: 119.4988 },
  { id: 'tw-penghu-wangan', name: '澎湖縣望安鄉', countryCode: 'TW', county: '澎湖縣', township: '望安鄉', lat: 23.3591, lon: 119.4924 },
  { id: 'tw-penghu-qimei', name: '澎湖縣七美鄉', countryCode: 'TW', county: '澎湖縣', township: '七美鄉', lat: 23.2084, lon: 119.4165 },
  // 金門縣 (6)
  { id: 'tw-kinmen-jincheng', name: '金門縣金城鎮', countryCode: 'TW', county: '金門縣', township: '金城鎮', lat: 24.4344, lon: 118.3124 },
  { id: 'tw-kinmen-jinsha', name: '金門縣金沙鎮', countryCode: 'TW', county: '金門縣', township: '金沙鎮', lat: 24.4906, lon: 118.405 },
  { id: 'tw-kinmen-jinhu', name: '金門縣金湖鎮', countryCode: 'TW', county: '金門縣', township: '金湖鎮', lat: 24.443, lon: 118.4089 },
  { id: 'tw-kinmen-jinning', name: '金門縣金寧鄉', countryCode: 'TW', county: '金門縣', township: '金寧鄉', lat: 24.4526, lon: 118.3267 },
  { id: 'tw-kinmen-lieyu', name: '金門縣烈嶼鄉', countryCode: 'TW', county: '金門縣', township: '烈嶼鄉', lat: 24.4312, lon: 118.2363 },
  { id: 'tw-kinmen-wuqiu', name: '金門縣烏坵鄉', countryCode: 'TW', county: '金門縣', township: '烏坵鄉', lat: 24.9928, lon: 119.446 },
  // 連江縣 (4)
  { id: 'tw-lienchiang-nangan', name: '連江縣南竿鄉', countryCode: 'TW', county: '連江縣', township: '南竿鄉', lat: 26.1542, lon: 119.9293 },
  { id: 'tw-lienchiang-beigan', name: '連江縣北竿鄉', countryCode: 'TW', county: '連江縣', township: '北竿鄉', lat: 26.2269, lon: 119.9885 },
  { id: 'tw-lienchiang-juguang', name: '連江縣莒光鄉', countryCode: 'TW', county: '連江縣', township: '莒光鄉', lat: 25.9736, lon: 119.9246 },
  { id: 'tw-lienchiang-dongyin', name: '連江縣東引鄉', countryCode: 'TW', county: '連江縣', township: '東引鄉', lat: 26.3692, lon: 120.4816 },
] as const;

/** 台灣完整地點目錄（22 縣市 + 368 鄉鎮市區，共 390 筆） */
export const TAIWAN_LOCATIONS: readonly LocationRef[] = [
  ...TAIWAN_COUNTIES,
  ...TAIWAN_TOWNSHIPS,
] as const;

const datasetByCountyId = new Map<string, CwaCountyDatasetIds>();
const datasetByCountyName = new Map<string, CwaCountyDatasetIds>();
for (const entry of CWA_COUNTY_DATASET_IDS) {
  datasetByCountyId.set(entry.countyId, entry);
  datasetByCountyName.set(entry.county, entry);
}

const locationById = new Map<string, LocationRef>();
const townshipById = new Map<string, LocationRef>();
const townshipsByCountyName = new Map<string, LocationRef[]>();
const townshipByFullName = new Map<string, LocationRef>();
const townshipsByShortName = new Map<string, LocationRef[]>();

for (const county of TAIWAN_COUNTIES) {
  locationById.set(county.id, county);
}

for (const township of TAIWAN_TOWNSHIPS) {
  locationById.set(township.id, township);
  townshipById.set(township.id, township);
  townshipByFullName.set(township.name, township);

  const byCounty = townshipsByCountyName.get(township.county) ?? [];
  byCounty.push(township);
  townshipsByCountyName.set(township.county, byCounty);

  if (township.township) {
    const byShort = townshipsByShortName.get(township.township) ?? [];
    byShort.push(township);
    townshipsByShortName.set(township.township, byShort);
  }
}

/** 依縣市 ID（如 'tw-taipei'）或縣市名稱（如 '臺北市' / '台北市'）查詢對應 CWA F-D0047 資料集代碼 */
export function findCwaCountyDatasets(countyIdOrName: string): CwaCountyDatasetIds | undefined {
  const trimmed = countyIdOrName.trim();
  if (!trimmed) {
    return undefined;
  }
  const byId = datasetByCountyId.get(trimmed);
  if (byId) {
    return byId;
  }
  return datasetByCountyName.get(normalizeTaiwanCountyName(trimmed));
}

/** 依縣市 ID（如 'tw-taipei'）或縣市名稱（如 '臺北市' / '台北市'）取得該縣市所有鄉鎮市區清單 */
export function findTaiwanTownshipsByCounty(countyIdOrName: string): LocationRef[] {
  const trimmed = countyIdOrName.trim();
  if (!trimmed) {
    return [];
  }
  const countyRef = findTaiwanCountyById(trimmed) ?? findTaiwanCountyByName(trimmed);
  if (!countyRef) {
    return [];
  }
  return [...(townshipsByCountyName.get(countyRef.county) ?? [])];
}

/** 依鄉鎮 ID（如 'tw-taipei-daan'）查找鄉鎮 LocationRef */
export function findTaiwanTownshipById(id: string): LocationRef | undefined {
  return townshipById.get(id.trim());
}

/**
 * 依名稱查找台灣鄉鎮市區（自動處理「台 → 臺」標準化）：
 * - 傳入雙參數 (county, township)：精準比對該縣市下指定鄉鎮（如 ('台北市', '大安區')）
 * - 傳入單參數 (name)：支援完整名稱（如 '臺北市大安區'、'台北市大安區'、'臺北市 大安區'）
 *   或全台無歧義之單一鄉鎮名（如 '板橋區'；重複名如 '大安區'、'東區' 需連同縣市名稱才回傳）
 */
export function findTaiwanTownshipByName(
  countyOrFullName: string,
  townshipName?: string,
): LocationRef | undefined {
  if (townshipName !== undefined) {
    const countyRef =
      findTaiwanCountyById(countyOrFullName) ?? findTaiwanCountyByName(countyOrFullName);
    if (!countyRef) {
      return undefined;
    }
    const normalizedTownship = normalizeTaiwanCountyName(townshipName);
    return (townshipsByCountyName.get(countyRef.county) ?? []).find(
      (item) => item.township === normalizedTownship,
    );
  }

  const compact = normalizeTaiwanCountyName(countyOrFullName).replaceAll(/\s+/g, '');
  if (!compact) {
    return undefined;
  }

  const exactFull = townshipByFullName.get(compact);
  if (exactFull) {
    return exactFull;
  }

  const shortMatches = townshipsByShortName.get(compact);
  if (shortMatches && shortMatches.length === 1) {
    return shortMatches[0];
  }

  return undefined;
}

/** 依 ID 查找任意台灣標準地點（涵蓋 22 縣市與 368 鄉鎮市區） */
export function findTaiwanLocationById(id: string): LocationRef | undefined {
  return locationById.get(id.trim());
}

/**
 * 依名稱查找任意台灣標準地點（涵蓋 22 縣市與 368 鄉鎮市區，自動處理「台 → 臺」標準化）：
 * - 傳入 (county, township) 時查詢指定鄉鎮
 * - 傳入單一字串時依序比對縣市與鄉鎮市區
 */
export function findTaiwanLocationByName(
  name: string,
  townshipName?: string,
): LocationRef | undefined {
  if (townshipName !== undefined) {
    return findTaiwanTownshipByName(name, townshipName);
  }
  return findTaiwanCountyByName(name) ?? findTaiwanTownshipByName(name);
}
