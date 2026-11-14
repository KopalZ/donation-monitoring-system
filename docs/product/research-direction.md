# 🔬 Kerangka Penelitian & Arah Ilmiah (Research Direction)
**Platform Multi-Source Financial Data Ingestion, Reconciliation & Analytics**  
*Bidang: Data Engineering & Financial Data Analytics*  
*Versi: 2.0.0-validated | Status: Dokumen Konseptual & Arsip Desain*

> [!NOTE]
> **Klarifikasi Ruang Lingkup Proyek**:  
> Dokumen ini merangkum kerangka teoretis dan metodologi pemodelan data finansial multi-sumber. Implementasi pada repositori ini **difokuskan sebagai tugas kuliah Manajemen Data (Semester 5) dan portofolio profesional aplikasi fungsional**, bukan untuk pengujian skripsi atau publikasi artikel ilmiah langsung. Eksperimen akademis komparatif dan penulisan paper ilmiah dikembangkan secara terpisah di luar repositori ini.

---

## 1. Latar Belakang & Permasalahan Penelitian (Research Problem)

Organisasi nirlaba, yayasan sosial, dan pengelola beasiswa perguruan tinggi di negara berkembang sering kali menghadapi kendala serius dalam akuntabilitas dan pencatatan arus kas masuk (*cash inflow*). Lembaga-lembaga ini menerima donasi publik dari berbagai kanal perbankan konvensional, bank syariah, bank digital, dan penyedia gerbang pembayaran (*payment gateway*). 

Permasalahan mendasar dalam rekayasa data (*data engineering*) pada domain ini adalah:

1. **Fragmentasi & Ketiadaan Standar Terbuka Berbiaya Rendah**:
   Integrasi langsung dengan *Open Banking API* resmi (seperti standar SNAP BI di Indonesia) memerlukan perjanjian kerja sama korporasi (*corporate agreement*), biaya lisensi/setup yang tinggi, serta audit kepatuhan perbankan yang tidak terjangkau bagi sebagian besar yayasan beasiswa non-profit. Akibatnya, notifikasi mutasi rekening yang tersedia secara operasional hanyalah aliran pesan email notifikasi semi-terstruktur (*unstructured/semi-structured email notifications*).
2. **Derau Data yang Tinggi (*Data Stream Noise*)**:
   Aliran pesan perbankan tidak hanya memuat mutasi kredit yang sah, tetapi juga bercampur dengan email promosi, peringatan login perangkat baru, pengiriman kode OTP, notifikasi mutasi debit pengeluaran, serta pemberitahuan transaksi gagal (*failed transactions*). Memperlakukan seluruh email bank sebagai transaksi sukses menghasilkan data korup (*false positive credit*).
3. **Risiko Integritas Data & Transaksi Ganda (*Duplicate & Idempotency Risks*)**:
   Ketidakstabilan jaringan, pengiriman ulang email oleh penyedia email (*network retry*), dan webhook callback yang berjalan asinkron dapat menyebabkan transaksi dicatat berulang kali (*double-crediting*), merusak keandalan buku besar keuangan.
4. **Permasalahan Rekonsiliasi Multivariat (*Entity Resolution & Reconciliation*)**:
   Dalam transfer manual, donatur sering mentransfer dana tanpa memasukkan berita acara atau salah memasukkan kode nominal unik. Ketergantungan tunggal pada kode nominal 3 digit memiliki risiko tabrakan data (*collision risk*) dan tidak dapat diandalkan sebagai bukti keaslian identitas transaksi.

---

## 2. Tujuan Penelitian (Research Objectives)

1. Merancang dan mengevaluasi arsitektur *data engineering pipeline* yang tangguh (*resilient*), berbiaya nol (*serverless zero-cost*), dan bekerja multi-sumber (inbox email 6 bank nasional + webhook HTTP).
2. Mengembangkan algoritma parsing heuristik kontekstual untuk mengekstraksi dan menormalisasi entitas transaksi perbankan heterogen ke dalam skema kanonikal ISO 8601 tanpa menggunakan kredensial perbankan aktif.
3. Membangun mekanisme deduplikasi persisten 2 lapis yang menjamin prinsip idempotensi mutlak pada lingkungan komputasi terdistribusi.
4. Merumuskan model rekonsiliasi berbasis multi-atribut (*multi-attribute transaction reconciliation*) yang mengklasifikasikan pencocokan ke dalam tiga zona keputusan: *Auto-Match*, *Ambiguous Match*, dan *Manual Review*.
5. Menyajikan pemodelan analitik arus kas (*cash flow analytics*) dan agregasi transparansi publik dengan proteksi ketat terhadap data pribadi (*Zero-PII*).

---

## 3. Rincian Pengujian Empiris Pertanyaan Penelitian (RQ1–RQ4)

### 3.1 RQ1: Akurasi Klasifikasi Kontekstual & Ekstraksi Entitas
> **Pertanyaan**: *Seberapa tinggi akurasi, presisi, dan recall dari algoritma klasifikasi kontekstual berbasis heuristik struktural dalam membedakan transaksi sukses, transaksi gagal, dan pesan non-transaksi dibandingkan dengan metode baseline (pencarian kata kunci sederhana)?*

* **Variabel Independen (IV)**: Metode Ekstraksi & Klasifikasi (Algoritma Heuristik Struktural yang Diusulkan vs. *Baseline Naive Keyword Search*).
* **Variabel Dependen (DV)**:
  - Classification Accuracy, Precision, Recall, F1-Score (pada 4 kelas: `TRANSACTION_SUCCESS`, `TRANSACTION_FAILED`, `NON_TRANSACTION`, `UNRECOGNIZED_FORMAT`).
  - Exact Match Accuracy untuk ekstraksi 4 entitas: Nominal, Tanggal Transaksi, Kanal Bank, dan Rekening Tersamar.
  - Processing Latency (durasi eksekusi per email dalam milidetik).
* **Dataset yang Diperlukan**:
  - $N = 120$ korpus email sintetis teranotasi (mencakup 6 bank: BRI, Bank Jago, BCA, Mandiri, BNI, BSI; masing-masing memuat varian Credit, Debit, Failed, OTP, dan Promo).
  - $N = 30$ korpus email riil teredaksi dari rekening peneliti (BRI dan Bank Jago).
* **Ground Truth**: Matriks label acuan manual (*human-annotated ground truth*) yang memuat label kelas dan nilai eksak nominal/tanggal/rekening dari setiap berkas pengujian.
* **Metode Baseline Pembanding**:
  - *Baseline Parser*: Pencarian kata kunci substring ("transfer", "uang masuk", "berhasil", "Rp") dipadukan dengan regex nominal sederhana tanpa analisis struktur tata letak tabel mutasi.
* **Metrik Evaluasi**:
  $$\text{Macro-F1} = \frac{1}{|C|} \sum_{c \in C} F_{1, c}, \quad \text{Field Extraction Accuracy (FEA)} = \frac{\text{Jumlah Ekstraksi Eksak Benar}}{\text{Total Sampel}}$$
* **Target Hipotesis Desain**:
  - $H_1$: Algoritma yang diusulkan mencapai $\text{Macro-F1} \ge 0.95$ dan secara signifikan mengungguli baseline ($\text{Macro-F1}_{\text{baseline}} < 0.75$) terutama pada isolasi email promosi dan transaksi gagal.
* **Prosedur Eksperimen**:
  1. Muat korpus dataset uji ke lingkungan pengujian VM terisolasi.
  2. Eksekusi parser baseline terhadap seluruh korpus, catat waktu eksekusi dan hasil ekstraksi.
  3. Eksekusi parser kontekstual yang diusulkan terhadap seluruh korpus yang sama, catat waktu eksekusi dan hasil ekstraksi.
  4. Hitung matriks kontingensi (TP, FP, TN, FN) dan lakukan uji beda signifikansi statistik (*McNemar's test*).
* **Ancaman Validitas (Threats to Validity)**:
  - *Internal*: Potensi bias penyusunan aturan regex heuristik yang terlalu menyesuaikan (*overfitting*) dengan struktur template email sintetis.
  - *External*: Perubahan tata letak HTML/teks email oleh bank di masa depan dapat menurunkan akurasi ekstraksi.

---

### 3.2 RQ2: Efektivitas Arsitektur Deduplikasi Persisten & Idempotensi
> **Pertanyaan**: *Sejauh mana arsitektur deduplikasi persisten 2-tingkat (Message-ID dan Transaction-ID) mampu mencegah duplikasi pencatatan buku besar di bawah kondisi simulasi replikasi jaringan dan concurrent webhook retries?*

* **Variabel Independen (IV)**: Arsitektur Deduplikasi (Deduplikasi Persisten 2-Tingkat yang Diusulkan vs. *Baseline Single-Key / In-Memory Cache*).
* **Variabel Dependen (DV)**:
  - False Duplicate Rate (FDR): Transaksi sah baru yang keliru ditolak sebagai duplikat.
  - Missed Duplicate Rate (MDR): Transaksi duplikat yang lolos dan tercatat ganda (*double-crediting*).
  - Throughput & Latensi per Transaksi (ms).
* **Dataset yang Diperlukan**:
  - Aliran simulasi 1.000 transaksi acak dengan injeksi duplikasi terkontrol: 10% duplikasi Message-ID identik, 10% duplikasi Transaction-ID identik, dan 5% replay serentak (*concurrent re-run*).
* **Ground Truth**: Log identitas acuan unik dari setiap event transaksi yang dibangkitkan generator simulasi.
* **Metode Baseline Pembanding**:
  - *Baseline In-Memory Cache*: Deduplikasi mengandalkan array/cache memori volatil dengan single key (`transaction_id` saja) tanpa pengecekan persisten ke media penyimpanan.
* **Metrik Evaluasi**:
  $$\text{MDR} = \frac{\text{Jumlah Duplikat Lolos}}{\text{Total Upaya Duplikasi Disuntikkan}}, \quad \text{FDR} = \frac{\text{Jumlah Transaksi Sah Ditolak}}{\text{Total Transaksi Sah}}$$
* **Target Hipotesis Desain**:
  - $H_1$: Arsitektur 2-tingkat yang diusulkan mampu menekan $\text{MDR}$ hingga $0.00\%$ dan $\text{FDR} = 0.00\%$, sedangkan baseline in-memory mengalami kebocoran data ($\text{MDR} > 5\%$) saat restart serverless atau pemindaian ulang batch.
* **Prosedur Eksperimen**:
  1. Bangkitkan 1.000 transaksi sintetis berlabel unik.
  2. Jalankan skenario injeksi duplikasi dan pemicuan konkuren.
  3. Lakukan restart container/proses untuk menguji ketahanan state.
  4. Periksa integritas baris basis data: pastikan jumlah baris tersimpan persis sama dengan jumlah transaksi unik asli.
* **Ancaman Validitas**:
  - Keterbatasan eksekusi konkurensi pada lingkungan uji lokal Node.js mungkin tidak sepenuhnya merefleksikan jitter jaringan internet global.

---

### 3.3 RQ3: Keandalan Rekonsiliasi Multi-Atribut vs Pencocokan Kode Tunggal
> **Pertanyaan**: *Bagaimana performa model rekonsiliasi multi-atribut (nominal, jendela waktu, kanal bank, dan identitas) dalam menekan False Match Rate (FMR) dibandingkan metode pencocokan nominal tunggal pada kondisi tabrakan kode unik?*

* **Variabel Independen (IV)**: Model Rekonsiliasi (Multi-Attribute Confidence Scoring dengan 3 Zona Keputusan vs. *Baseline Single-Attribute Exact Amount Match*).
* **Variabel Dependen (DV)**:
  - False Match Rate (FMR): Mutasi bank yang salah dikreditkan ke reservasi donasi yang bukan miliknya.
  - True Match Rate (TMR / Recall): Mutasi bank sah yang berhasil dicocokkan ke reservasi donatur yang tepat.
  - Ambiguity Rate (AR): Proporsi transaksi yang diarahkan ke antrean peninjauan manual bendahara.
* **Dataset yang Diperlukan**:
  - 500 reservasi donasi dengan simulasi tabrakan kode unik sengaja (30% reservasi memiliki total nominal akhir yang identik akibat *Birthday Paradox* dan *cross-nominal collision*).
  - 500 mutasi bank pasangan, di mana 10% mentransfer tanpa kode unik, 5% mentransfer melewati batas 24 jam, dan 5% salah kanal bank.
* **Ground Truth**: Matriks pemetaan deterministik antara ID Reservasi Donasi (`payments.id`) dan ID Mutasi Bank (`bank_transactions.transaction_id`).
* **Metode Baseline Pembanding**:
  - *Baseline Single-Attribute Match*: Pencocokan naif yang menganggap setiap mutasi dengan nominal yang sama dengan tagihan donasi otomatis berstatus sah, tanpa memvalidasi jendela waktu kedaluwarsa atau kanal bank.
* **Metrik Evaluasi**:
  $$\text{FMR} = \frac{\text{Salah Pasang Mutasi ke Donasi Lain}}{\text{Total Pasangan Mutasi Terbentuk}}, \quad \text{TMR} = \frac{\text{Pencocokan Benar}}{\text{Total Mutasi Berpasangan Sah}}$$
* **Target Hipotesis Desain**:
  - $H_1$: Model multi-atribut menekan $\text{FMR}$ hingga mendekati $0.00\%$ dengan mengalihkan seluruh kasus tabrakan nominal ke zona `AMBIGUOUS_MATCH`, sedangkan baseline menghasilkan $\text{FMR} \ge 15\%$ akibat salah memasangkan mutasi pada donatur lain.
* **Prosedur Eksperimen**:
  1. Masukkan dataset reservasi donasi ke database uji.
  2. Alirkan mutasi bank satu per satu.
  3. Catat keputusan sistem: apakah mutasi masuk ke `AUTO_MATCH`, `AMBIGUOUS_MATCH`, atau `MANUAL_REVIEW`.
  4. Bandingkan hasil penautan dengan matriks ground truth.
* **Ancaman Validitas**:
  - Atribut identitas donatur sering kali tidak tercantum lengkap pada notifikasi bank Indonesia, sehingga eksperimen harus menguji performa saat $C_{\text{identity}} = \text{NULL}$.

---

### 3.4 RQ4: Efisiensi Latensi Analitik & Transparansi Arus Kas
> **Pertanyaan**: *Bagaimana pemodelan data pra-agregasi (Daily Summary) mempengaruhi latensi pemuatan dashboard analitik eksekutif dan mitigasi risiko kebocoran PII pada arsitektur spreadsheet serverless?*

* **Variabel Independen (IV)**: Pemodelan Data Analitik (Tabel Pra-Agregasi `Daily Summary` + Endpoint Publik Tersanitasi vs. *Baseline Full-Table Scan pada Buku Besar Transaksi*).
* **Variabel Dependen (DV)**:
  - Query Response Latency (persentil p50, p95, p99 dalam milidetik).
  - Frekuensi Terjadinya Google Apps Script Execution Timeout (> 6 menit).
  - PII Exposure Metric (0% pada endpoint publik).
* **Dataset yang Diperlukan**:
  - Buku besar transaksi dengan pertumbuhan volume sintetis bertahap: 100, 500, 1.000, 5.000, dan 10.000 baris transaksi.
* **Ground Truth**: Nilai matematis eksak dari total saldo terkumpul dan mutasi harian.
* **Metode Baseline Pembanding**:
  - *Baseline Dynamic Aggregation*: Setiap kali dashboard dibuka, sistem membaca seluruh baris tab `Transactions` dari baris 2 hingga baris $N$, melakukan looping di memori untuk menghitung total nominal dan breakdown bank.
* **Metrik Evaluasi**:
  - Latensi pemuatan data dashboard (detik), konsumsi memori eksekusi GAS, dan audit keberadaan string PII pada respons JSON publik.
* **Target Hipotesis Desain**:
  - $H_1$: Pendekatan pra-agregasi menjaga latensi pembacaan tetap konstan ($< 1.5$ detik) terlepas dari pertumbuhan baris transaksi hingga 10.000 baris, sedangkan metode baseline mengalami peningkatan latensi linear ($O(N)$) dan melampaui batas timeout eksekusi pada volume tinggi.

---

## 4. Evaluasi Kekuatan Kontribusi Akademis (Tingkat Sarjana / S1)

Penelitian ini dievaluasi memiliki **kontribusi ilmiah yang sangat kuat dan relevan untuk skripsi / tugas akhir program Sarjana (S1) Ilmu Komputer / Sistem Informasi / Rekayasa Perangkat Lunak / Sains Data**:

1. **Relevansi Nyata Domain Finansial Non-Profit**:
   Menyelesaikan permasalahan riil akuntabilitas yayasan beasiswa yang selama ini terkendala mahalnya infrastruktur perbankan komersial.
2. **Kombinasi Rekayasa Perangkat Lunak & Rekayasa Data**:
   Tidak sekadar membangun aplikasi antarmuka (*CRUD web app*), tetapi berfokus pada rancang bangun *data pipeline*, penanganan *data stream noise*, deduplikasi persisten, algoritma resolusi entitas (*entity resolution*), dan analisis latensi sistem terdistribusi.
3. **Metodologi Eksperimental Rigorous**:
   Memiliki 4 pertanyaan penelitian komparatif dengan variabel yang terukur, baseline pembanding, metrik evaluasi formal, dan dataset sintetis/riil teranotasi.
4. **Kejujuran Ilmiah (Academic Integrity)**:
   Penelitian tidak memaksakan klaim teknologi yang belum diimplementasikan (seperti AI/LLM), melainkan membedah secara ilmiah keunggulan dan batasan metode heuristik deterministik dan pencocokan probabilitas multi-atribut.
