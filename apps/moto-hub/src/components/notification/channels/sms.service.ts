import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

/**
 * SMS through Eskiz.uz (https://notify.eskiz.uz), the usual gateway for Uzbek numbers.
 *   ESKIZ_EMAIL, ESKIZ_PASSWORD - the Eskiz cabinet login
 *   ESKIZ_FROM                  - sender name, "4546" until a nickname is approved
 * With no credentials every send is skipped with a warning, so the rest of the
 * notification flow keeps working. Eskiz only delivers texts whose template was
 * approved in the cabinet; an unapproved text is rejected and logged here.
 */
@Injectable()
export class SmsService {
	private readonly logger = new Logger('SmsService');
	private readonly baseUrl = 'https://notify.eskiz.uz/api';
	private token: string | null = null;
	private tokenAt = 0;

	constructor(private readonly httpService: HttpService) {}

	/** Normalises to 998XXXXXXXXX; returns null for anything that is not an Uzbek mobile. */
	public static normalizePhone(raw?: string | null): string | null {
		if (!raw || raw.includes('#del#')) return null;
		let digits = String(raw).replace(/\D/g, '');
		if (digits.length === 9) digits = `998${digits}`;
		return /^998\d{9}$/.test(digits) ? digits : null;
	}

	private async getToken(force = false): Promise<string | null> {
		const email = process.env.ESKIZ_EMAIL;
		const password = process.env.ESKIZ_PASSWORD;
		if (!email || !password) return null;
		// Eskiz tokens live 30 days; renew after 25 to stay clear of the edge.
		if (!force && this.token && Date.now() - this.tokenAt < 25 * 24 * 3600 * 1000) return this.token;
		const resp = await firstValueFrom(
			this.httpService.post(`${this.baseUrl}/auth/login`, { email, password }, { timeout: 15000 }),
		);
		this.token = resp.data?.data?.token ?? null;
		this.tokenAt = Date.now();
		return this.token;
	}

	public async send(rawPhone: string | null | undefined, message: string): Promise<boolean> {
		const phone = SmsService.normalizePhone(rawPhone);
		if (!phone) {
			this.logger.warn(`SMS skipped: "${rawPhone ?? ''}" is not an Uzbek mobile number.`);
			return false;
		}
		try {
			let token = await this.getToken();
			if (!token) {
				this.logger.warn('ESKIZ_EMAIL / ESKIZ_PASSWORD not set — skipping SMS.');
				return false;
			}
			const post = (t: string) =>
				firstValueFrom(
					this.httpService.post(
						`${this.baseUrl}/message/sms/send`,
						{ mobile_phone: phone, message, from: process.env.ESKIZ_FROM || '4546' },
						{ headers: { Authorization: `Bearer ${t}` }, timeout: 15000 },
					),
				);
			try {
				await post(token);
			} catch (err: any) {
				if (err?.response?.status !== 401) throw err;
				token = await this.getToken(true);
				if (!token) return false;
				await post(token);
			}
			this.logger.verbose(`SMS sent to ${phone.slice(0, 5)}*****.`);
			return true;
		} catch (err: any) {
			const detail = err?.response?.data ? JSON.stringify(err.response.data) : err?.message;
			this.logger.error(`Failed to send SMS: ${detail}`);
			return false;
		}
	}
}
