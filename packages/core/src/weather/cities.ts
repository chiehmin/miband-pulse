/**
 * Curated offline city catalog with coarse city-center coordinates (~0.01° / ~1–10 km)
 * for privacy-preserving outdoor workout weather lookups without OS GPS permissions.
 */

export type WeatherCityRegion = 'TW' | 'CN' | 'ASIA' | 'WORLD';

export interface WeatherCity {
  id: string;
  region: WeatherCityRegion;
  nameEn: string;
  nameZhTw: string;
  nameZhCn: string;
  /** Coarse city-center latitude (rounded to 2 decimal places). */
  lat: number;
  /** Coarse city-center longitude (rounded to 2 decimal places). */
  lon: number;
  /** Standard UTC offset in minutes (e.g. 480 for UTC+8). */
  stdOffsetMin: number;
  /** Daylight-saving UTC offset in minutes (equals `stdOffsetMin` when DST is not observed). */
  dstOffsetMin: number;
}

export const WEATHER_CITIES: readonly WeatherCity[] = [
  // Taiwan
  { id: 'taipei', region: 'TW', nameEn: 'Taipei', nameZhTw: '台北', nameZhCn: '台北', lat: 25.03, lon: 121.56, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'new-taipei', region: 'TW', nameEn: 'New Taipei', nameZhTw: '新北', nameZhCn: '新北', lat: 25.01, lon: 121.46, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'keelung', region: 'TW', nameEn: 'Keelung', nameZhTw: '基隆', nameZhCn: '基隆', lat: 25.13, lon: 121.74, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'taoyuan', region: 'TW', nameEn: 'Taoyuan', nameZhTw: '桃園', nameZhCn: '桃园', lat: 24.99, lon: 121.3, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'hsinchu', region: 'TW', nameEn: 'Hsinchu', nameZhTw: '新竹', nameZhCn: '新竹', lat: 24.8, lon: 120.97, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'taichung', region: 'TW', nameEn: 'Taichung', nameZhTw: '台中', nameZhCn: '台中', lat: 24.15, lon: 120.67, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'chiayi', region: 'TW', nameEn: 'Chiayi', nameZhTw: '嘉義', nameZhCn: '嘉义', lat: 23.48, lon: 120.45, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'tainan', region: 'TW', nameEn: 'Tainan', nameZhTw: '台南', nameZhCn: '台南', lat: 22.99, lon: 120.21, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'kaohsiung', region: 'TW', nameEn: 'Kaohsiung', nameZhTw: '高雄', nameZhCn: '高雄', lat: 22.63, lon: 120.3, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'yilan', region: 'TW', nameEn: 'Yilan', nameZhTw: '宜蘭', nameZhCn: '宜兰', lat: 24.75, lon: 121.75, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'hualien', region: 'TW', nameEn: 'Hualien', nameZhTw: '花蓮', nameZhCn: '花莲', lat: 23.99, lon: 121.6, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'taitung', region: 'TW', nameEn: 'Taitung', nameZhTw: '台東', nameZhCn: '台东', lat: 22.76, lon: 121.14, stdOffsetMin: 480, dstOffsetMin: 480 },

  // Mainland China
  { id: 'beijing', region: 'CN', nameEn: 'Beijing', nameZhTw: '北京', nameZhCn: '北京', lat: 39.9, lon: 116.41, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'shanghai', region: 'CN', nameEn: 'Shanghai', nameZhTw: '上海', nameZhCn: '上海', lat: 31.23, lon: 121.47, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'shenzhen', region: 'CN', nameEn: 'Shenzhen', nameZhTw: '深圳', nameZhCn: '深圳', lat: 22.54, lon: 114.06, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'guangzhou', region: 'CN', nameEn: 'Guangzhou', nameZhTw: '廣州', nameZhCn: '广州', lat: 23.13, lon: 113.26, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'hangzhou', region: 'CN', nameEn: 'Hangzhou', nameZhTw: '杭州', nameZhCn: '杭州', lat: 30.27, lon: 120.15, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'nanjing', region: 'CN', nameEn: 'Nanjing', nameZhTw: '南京', nameZhCn: '南京', lat: 32.06, lon: 118.8, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'suzhou', region: 'CN', nameEn: 'Suzhou', nameZhTw: '蘇州', nameZhCn: '苏州', lat: 31.3, lon: 120.59, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'chengdu', region: 'CN', nameEn: 'Chengdu', nameZhTw: '成都', nameZhCn: '成都', lat: 30.57, lon: 104.07, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'chongqing', region: 'CN', nameEn: 'Chongqing', nameZhTw: '重慶', nameZhCn: '重庆', lat: 29.56, lon: 106.55, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'wuhan', region: 'CN', nameEn: 'Wuhan', nameZhTw: '武漢', nameZhCn: '武汉', lat: 30.59, lon: 114.31, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'xian', region: 'CN', nameEn: "Xi'an", nameZhTw: '西安', nameZhCn: '西安', lat: 34.34, lon: 108.94, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'xiamen', region: 'CN', nameEn: 'Xiamen', nameZhTw: '廈門', nameZhCn: '厦门', lat: 24.48, lon: 118.09, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'tianjin', region: 'CN', nameEn: 'Tianjin', nameZhTw: '天津', nameZhCn: '天津', lat: 39.08, lon: 117.2, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'qingdao', region: 'CN', nameEn: 'Qingdao', nameZhTw: '青島', nameZhCn: '青岛', lat: 36.07, lon: 120.38, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'changsha', region: 'CN', nameEn: 'Changsha', nameZhTw: '長沙', nameZhCn: '长沙', lat: 28.23, lon: 112.94, stdOffsetMin: 480, dstOffsetMin: 480 },

  // Asia-Pacific
  { id: 'hong-kong', region: 'ASIA', nameEn: 'Hong Kong', nameZhTw: '香港', nameZhCn: '香港', lat: 22.32, lon: 114.17, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'macau', region: 'ASIA', nameEn: 'Macau', nameZhTw: '澳門', nameZhCn: '澳门', lat: 22.2, lon: 113.54, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'singapore', region: 'ASIA', nameEn: 'Singapore', nameZhTw: '新加坡', nameZhCn: '新加坡', lat: 1.35, lon: 103.82, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'kuala-lumpur', region: 'ASIA', nameEn: 'Kuala Lumpur', nameZhTw: '吉隆坡', nameZhCn: '吉隆坡', lat: 3.14, lon: 101.69, stdOffsetMin: 480, dstOffsetMin: 480 },
  { id: 'tokyo', region: 'ASIA', nameEn: 'Tokyo', nameZhTw: '東京', nameZhCn: '东京', lat: 35.68, lon: 139.65, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'osaka', region: 'ASIA', nameEn: 'Osaka', nameZhTw: '大阪', nameZhCn: '大阪', lat: 34.69, lon: 135.5, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'kyoto', region: 'ASIA', nameEn: 'Kyoto', nameZhTw: '京都', nameZhCn: '京都', lat: 35.01, lon: 135.77, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'fukuoka', region: 'ASIA', nameEn: 'Fukuoka', nameZhTw: '福岡', nameZhCn: '福冈', lat: 33.59, lon: 130.4, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'sapporo', region: 'ASIA', nameEn: 'Sapporo', nameZhTw: '札幌', nameZhCn: '札幌', lat: 43.06, lon: 141.35, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'seoul', region: 'ASIA', nameEn: 'Seoul', nameZhTw: '首爾', nameZhCn: '首尔', lat: 37.57, lon: 126.98, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'busan', region: 'ASIA', nameEn: 'Busan', nameZhTw: '釜山', nameZhCn: '釜山', lat: 35.18, lon: 129.08, stdOffsetMin: 540, dstOffsetMin: 540 },
  { id: 'bangkok', region: 'ASIA', nameEn: 'Bangkok', nameZhTw: '曼谷', nameZhCn: '曼谷', lat: 13.76, lon: 100.5, stdOffsetMin: 420, dstOffsetMin: 420 },
  { id: 'ho-chi-minh', region: 'ASIA', nameEn: 'Ho Chi Minh City', nameZhTw: '胡志明市', nameZhCn: '胡志明市', lat: 10.82, lon: 106.63, stdOffsetMin: 420, dstOffsetMin: 420 },
  { id: 'sydney', region: 'ASIA', nameEn: 'Sydney', nameZhTw: '雪梨', nameZhCn: '悉尼', lat: -33.87, lon: 151.21, stdOffsetMin: 600, dstOffsetMin: 660 },
  { id: 'melbourne', region: 'ASIA', nameEn: 'Melbourne', nameZhTw: '墨爾本', nameZhCn: '墨尔本', lat: -37.81, lon: 144.96, stdOffsetMin: 600, dstOffsetMin: 660 },
  { id: 'auckland', region: 'ASIA', nameEn: 'Auckland', nameZhTw: '奧克蘭', nameZhCn: '奥克兰', lat: -36.85, lon: 174.76, stdOffsetMin: 720, dstOffsetMin: 780 },

  // Americas & Europe
  { id: 'san-francisco', region: 'WORLD', nameEn: 'San Francisco', nameZhTw: '舊金山', nameZhCn: '旧金山', lat: 37.77, lon: -122.42, stdOffsetMin: -480, dstOffsetMin: -420 },
  { id: 'los-angeles', region: 'WORLD', nameEn: 'Los Angeles', nameZhTw: '洛杉磯', nameZhCn: '洛杉矶', lat: 34.05, lon: -118.24, stdOffsetMin: -480, dstOffsetMin: -420 },
  { id: 'seattle', region: 'WORLD', nameEn: 'Seattle', nameZhTw: '西雅圖', nameZhCn: '西雅图', lat: 47.61, lon: -122.33, stdOffsetMin: -480, dstOffsetMin: -420 },
  { id: 'vancouver', region: 'WORLD', nameEn: 'Vancouver', nameZhTw: '溫哥華', nameZhCn: '温哥华', lat: 49.28, lon: -123.12, stdOffsetMin: -480, dstOffsetMin: -420 },
  { id: 'new-york', region: 'WORLD', nameEn: 'New York', nameZhTw: '紐約', nameZhCn: '纽约', lat: 40.71, lon: -74.01, stdOffsetMin: -300, dstOffsetMin: -240 },
  { id: 'boston', region: 'WORLD', nameEn: 'Boston', nameZhTw: '波士頓', nameZhCn: '波士顿', lat: 42.36, lon: -71.06, stdOffsetMin: -300, dstOffsetMin: -240 },
  { id: 'chicago', region: 'WORLD', nameEn: 'Chicago', nameZhTw: '芝加哥', nameZhCn: '芝加哥', lat: 41.88, lon: -87.63, stdOffsetMin: -360, dstOffsetMin: -300 },
  { id: 'austin', region: 'WORLD', nameEn: 'Austin', nameZhTw: '奧斯汀', nameZhCn: '奥斯汀', lat: 30.27, lon: -97.74, stdOffsetMin: -360, dstOffsetMin: -300 },
  { id: 'toronto', region: 'WORLD', nameEn: 'Toronto', nameZhTw: '多倫多', nameZhCn: '多伦多', lat: 43.65, lon: -79.38, stdOffsetMin: -300, dstOffsetMin: -240 },
  { id: 'london', region: 'WORLD', nameEn: 'London', nameZhTw: '倫敦', nameZhCn: '伦敦', lat: 51.51, lon: -0.13, stdOffsetMin: 0, dstOffsetMin: 60 },
  { id: 'paris', region: 'WORLD', nameEn: 'Paris', nameZhTw: '巴黎', nameZhCn: '巴黎', lat: 48.86, lon: 2.35, stdOffsetMin: 60, dstOffsetMin: 120 },
  { id: 'berlin', region: 'WORLD', nameEn: 'Berlin', nameZhTw: '柏林', nameZhCn: '柏林', lat: 52.52, lon: 13.4, stdOffsetMin: 60, dstOffsetMin: 120 },
  { id: 'amsterdam', region: 'WORLD', nameEn: 'Amsterdam', nameZhTw: '阿姆斯特丹', nameZhCn: '阿姆斯特丹', lat: 52.37, lon: 4.9, stdOffsetMin: 60, dstOffsetMin: 120 },
  { id: 'zurich', region: 'WORLD', nameEn: 'Zurich', nameZhTw: '蘇黎世', nameZhCn: '苏黎世', lat: 47.37, lon: 8.54, stdOffsetMin: 60, dstOffsetMin: 120 },
  { id: 'madrid', region: 'WORLD', nameEn: 'Madrid', nameZhTw: '馬德里', nameZhCn: '马德里', lat: 40.42, lon: -3.7, stdOffsetMin: 60, dstOffsetMin: 120 },
] as const;

const CITY_MAP = new Map<string, WeatherCity>(WEATHER_CITIES.map((c) => [c.id, c]));

export function findWeatherCity(id: string | null | undefined): WeatherCity | null {
  if (!id || typeof id !== 'string') return null;
  return CITY_MAP.get(id.trim().toLowerCase()) ?? null;
}

export function isValidWeatherCityId(id: string | null | undefined): boolean {
  return findWeatherCity(id) !== null;
}

/**
 * Checks whether a workout's recorded UTC offset matches the selected city's standard
 * or DST offset (within ±15 min), preventing travel workouts in another timezone from
 * inheriting home-city weather. When the workout carries no `tzOffsetMin`, returns true.
 */
export function isWorkoutTimezoneCompatibleWithCity(
  workoutTzOffsetMin: number | null | undefined,
  city: WeatherCity,
): boolean {
  if (workoutTzOffsetMin == null || !Number.isFinite(workoutTzOffsetMin)) return true;
  return (
    Math.abs(workoutTzOffsetMin - city.stdOffsetMin) <= 15 ||
    Math.abs(workoutTzOffsetMin - city.dstOffsetMin) <= 15
  );
}
