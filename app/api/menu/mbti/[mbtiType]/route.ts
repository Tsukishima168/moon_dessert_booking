import { NextRequest, NextResponse } from 'next/server';
import { getMBTIDessertContract } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// R3：站內跨站連結（同屬 *.kiwimu.com）不用 utm_*，改用單一
// from=<來源站>_<位置> 參數，讀取端請先讀 from 再 fallback utm_source。
// 這支 API 回傳的連結是掛在 kiwimu.com 測驗結果頁上的 CTA（不是 shop 自己的
// 頁面），所以來源站要標 mbti，不是 shop；mbti=<TYPE> 是商城首頁用來優先顯示
// 對應靈魂甜點的既有業務參數。
const buildShopCtaUrl = (mbtiType: string) => {
  const url = new URL('https://shop.kiwimu.com/');
  url.searchParams.set('from', 'mbti_result_dessert');
  url.searchParams.set('mbti', mbtiType.toUpperCase());
  return url.toString();
};

const buildMapMenuUrl = (mbtiType: string) => {
  const url = new URL('https://map.kiwimu.com/menu');
  url.searchParams.set('from', 'mbti_result_dessert');
  url.searchParams.set('mbti', mbtiType.toUpperCase());
  return url.toString();
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ mbtiType: string }> }
) {
  try {
    const { mbtiType: rawMbtiType } = await params;
    const mbtiType = rawMbtiType?.trim().toUpperCase();
    if (!mbtiType) {
      return NextResponse.json(
        { success: false, message: '缺少 MBTI 類型', data: null },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const dessert = await getMBTIDessertContract(mbtiType);
    if (!dessert) {
      return NextResponse.json(
        { success: false, message: '找不到 MBTI 對應資料', data: null },
        { status: 404, headers: CORS_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          ...dessert,
          resolved: Boolean(dessert.menu_item_id),
          cta_url: buildShopCtaUrl(mbtiType),
          menu_url: buildMapMenuUrl(mbtiType),
        },
      },
      { headers: CORS_HEADERS }
    );
  } catch (error) {
    console.error('[API] /api/menu/mbti/[mbtiType] error:', error);
    return NextResponse.json(
      {
        success: false,
        data: null,
        message: '目前無法載入甜點推薦，請稍後重試。',
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
