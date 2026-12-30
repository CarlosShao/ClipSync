import { apiGet } from '@/api/client';
import type { FeedbackItem, FeedbackListParams, PageData } from '@/api/types';

/**
 * 用户反馈工单域（只读）。
 *
 * 服务端契约：GET /api/admin/feedback?page=1&pageSize=20&status=&category=
 * 需要权限 admin.feedback.view，返回 { code: 0, data: { items, total, page, pageSize } }。
 * 本域分页壳用 items（与退款审核域一致），形状转换收在本文件，
 * 上层继续使用 useTableQuery 认的 PageData.list。
 */
export interface FeedbackListResp {
  items: FeedbackItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 反馈工单列表（服务端分页；status/category 为 all 时不透传，避免服务端按字面值过滤） */
export async function getFeedbackList(params: FeedbackListParams): Promise<PageData<FeedbackItem>> {
  const query: Record<string, string | number> = {
    page: params.page,
    pageSize: params.pageSize,
  };
  if (params.status && params.status !== 'all') query.status = params.status;
  if (params.category && params.category !== 'all') query.category = params.category;

  const resp = await apiGet<FeedbackListResp>('/admin/feedback', { params: query });
  return {
    list: resp.items,
    total: resp.total,
    page: resp.page,
    pageSize: resp.pageSize,
  };
}
