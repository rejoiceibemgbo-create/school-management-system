
'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Award,
  Download,
  Printer,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  AcademicSession,
  AcademicTerm,
  SchoolClass,
  Subject,
} from '@/lib/types';

interface BroadsheetRow {
  studentId: string;
  admissionNumber: string;
  studentName: string;
  gender: string;
  position: number;
  subjectScores: Record<string, number | null>;
  totalScore: number;
  averageScore: number;
  overallGrade: string;
  overallRemark: string;
  passedCount: number;
  failedCount: number;
}

interface BroadsheetStatistics {
  totalStudents: number;
  classAverage: number;
  highestAverage: number;
  lowestAverage: number;
  overallPassRate: number;
  passedOverall: number;
  failedOverall: number;
}

export default function BroadsheetView() {
  const [sessions, setSessions] = useState<AcademicSession[]>([]);
  const [terms, setTerms] = useState<AcademicTerm[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);

  const [selectedSession, setSelectedSession] = useState('');
  const [selectedTerm, setSelectedTerm] = useState('');
  const [selectedClass, setSelectedClass] = useState('');

  const [broadsheetData, setBroadsheetData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [metadataLoading, setMetadataLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  // Fetch sessions, terms and classes.
  useEffect(() => {
    let cancelled = false;

    const fetchMetadata = async () => {
      try {
        setMetadataLoading(true);

        const [sessRes, clsRes] = await Promise.all([
          fetch('/api/sessions', { credentials: 'same-origin' }),
          fetch('/api/classes', { credentials: 'same-origin' }),
        ]);

        const [sessData, clsData] = await Promise.all([
          sessRes.json(),
          clsRes.json(),
        ]);

        if (!sessRes.ok) {
          throw new Error(sessData.error || 'Unable to load sessions.');
        }

        if (!clsRes.ok) {
          throw new Error(clsData.error || 'Unable to load classes.');
        }

        if (cancelled) return;

        if (Array.isArray(sessData.sessions)) {
          setSessions(sessData.sessions);

          const activeSession =
            sessData.sessions.find((s: any) => s.isCurrent) ||
            sessData.sessions[0];

          if (activeSession) {
            setSelectedSession(activeSession.id);
          }
        }

        if (Array.isArray(sessData.terms)) {
          setTerms(sessData.terms);

          const activeTerm =
            sessData.terms.find((t: any) => t.isCurrent) ||
            sessData.terms[0];

          if (activeTerm) {
            setSelectedTerm(activeTerm.id);
          }
        }

        if (Array.isArray(clsData.classes)) {
          setClasses(clsData.classes);

          if (clsData.classes.length > 0) {
            setSelectedClass(clsData.classes[0].id);
          }
        }
      } catch (error) {
        console.error('Broadsheet metadata error:', error);

        if (!cancelled) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Unable to load broadsheet filters.'
          );
        }
      } finally {
        if (!cancelled) {
          setMetadataLoading(false);
        }
      }
    };

    fetchMetadata();

    return () => {
      cancelled = true;
    };
  }, []);

  // Load broadsheet data.
  const loadBroadsheet = useCallback(async () => {
    if (!selectedSession || !selectedTerm || !selectedClass) {
      return;
    }

    try {
      setLoading(true);
      setErrorMessage('');

      const params = new URLSearchParams({
        classId: selectedClass,
        sessionId: selectedSession,
        termId: selectedTerm,
      });

      const res = await fetch(`/api/broadsheet?${params.toString()}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(
          data.error || `Unable to load broadsheet (${res.status}).`
        );
      }

      if (!Array.isArray(data.rows) || !Array.isArray(data.subjects)) {
        throw new Error('The server returned an invalid broadsheet response.');
      }

      setBroadsheetData(data);
    } catch (error) {
      console.error('Broadsheet loading error:', error);

      setBroadsheetData(null);

      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Failed to load broadsheet.'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedSession, selectedTerm, selectedClass]);

  useEffect(() => {
    loadBroadsheet();
  }, [loadBroadsheet]);

  // Print broadsheet.
  const handlePrint = () => {
    if (rows.length === 0) {
      alert('There is no broadsheet data to print.');
      return;
    }

    window.print();
  };

  // Export broadsheet to Excel.
  const handleExportExcel = () => {
    if (!broadsheetData || rows.length === 0) {
      alert('No broadsheet data to export.');
      return;
    }

    const excelRows = rows.map((row: BroadsheetRow) => {
      const rowObj: Record<string, any> = {
        Position: formatOrdinal(row.position),
        'Admission Number': row.admissionNumber,
        'Student Name': row.studentName,
        Gender: row.gender || '',
      };

      subjects.forEach((subject) => {
        rowObj[subject.name] =
          row.subjectScores?.[subject.id] ?? '';
      });

      rowObj['Total Score'] = row.totalScore;
      rowObj['Average %'] = row.averageScore;
      rowObj['Grade'] = row.overallGrade;
      rowObj['Passed'] = row.passedCount;
      rowObj['Failed'] = row.failedCount;

      return rowObj;
    });

    const summaryRows = [
      {},
      {
        Position: 'CLASS SUMMARY',
        'Student Name': `Total Pupils: ${stats.totalStudents}`,
      },
      {
        'Student Name': `Class Average: ${stats.classAverage}%`,
      },
      {
        'Student Name': `Highest Average: ${stats.highestAverage}%`,
      },
      {
        'Student Name': `Lowest Average: ${stats.lowestAverage}%`,
      },
      {
        'Student Name': `Pass Rate: ${stats.overallPassRate}%`,
      },
    ];

    const ws = XLSX.utils.json_to_sheet([
      ...excelRows,
      ...summaryRows,
    ]);

    ws['!cols'] = [
      { wch: 12 },
      { wch: 20 },
      { wch: 30 },
      { wch: 12 },
      ...subjects.map(() => ({ wch: 14 })),
      { wch: 14 },
      { wch: 14 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
    ];

    const wb = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(wb, ws, 'Broadsheet');

    const className = String(
      broadsheetData.className || 'Class'
    ).replace(/[^a-zA-Z0-9_-]/g, '_');

    const termName = String(
      broadsheetData.termName || 'Term'
    ).replace(/[^a-zA-Z0-9_-]/g, '_');

    XLSX.writeFile(
      wb,
      `Broadsheet_${className}_${termName}.xlsx`
    );
  };

  // Format student position.
  const formatOrdinal = (n: number) => {
    const remainder = n % 100;

    if (remainder >= 11 && remainder <= 13) {
      return `${n}th`;
    }

    switch (n % 10) {
      case 1:
        return `${n}st`;
      case 2:
        return `${n}nd`;
      case 3:
        return `${n}rd`;
      default:
        return `${n}th`;
    }
  };

  const rows: BroadsheetRow[] = broadsheetData?.rows || [];

  const subjects: Subject[] =
    broadsheetData?.subjects || [];

  const stats: BroadsheetStatistics =
    broadsheetData?.statistics || {
      totalStudents: 0,
      classAverage: 0,
      highestAverage: 0,
      lowestAverage: 0,
      overallPassRate: 0,
      passedOverall: 0,
      failedOverall: 0,
    };

  const availableTerms = terms.filter(
    (term) => term.sessionId === selectedSession
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl shadow-xs border border-slate-200 p-5 no-print">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 flex items-center space-x-2">
              <Award className="w-5 h-5 text-indigo-600" />
              <span>Class Result Summary (Master Broadsheet)</span>
            </h2>

            <p className="text-xs text-slate-500 mt-0.5">
              Comprehensive ranking and master performance sheet for all students in the class.
            </p>
          </div>

          <div className="flex items-center space-x-2 self-start md:self-auto">
            <button
              onClick={handleExportExcel}
              disabled={rows.length === 0 || loading}
              className="flex items-center space-x-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 transition-colors disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              <span>Export Excel</span>
            </button>

            <button
              onClick={handlePrint}
              disabled={rows.length === 0 || loading}
              className="flex items-center space-x-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              <span>Print Broadsheet</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-5 pt-4 border-t border-slate-100">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Academic Session
            </label>

            <select
              value={selectedSession}
              onChange={(e) => {
                const nextSession = e.target.value;
                setSelectedSession(nextSession);

                const nextTerms = terms.filter(
                  (term) => term.sessionId === nextSession
                );

                const currentTerm =
                  nextTerms.find((term: any) => term.isCurrent) ||
                  nextTerms[0];

                setSelectedTerm(currentTerm?.id || '');
              }}
              disabled={metadataLoading}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 font-semibold"
            >
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Term
            </label>

            <select
              value={selectedTerm}
              onChange={(e) => setSelectedTerm(e.target.value)}
              disabled={metadataLoading || availableTerms.length === 0}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 font-semibold"
            >
              {availableTerms.map((term) => (
                <option key={term.id} value={term.id}>
                  {term.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Class
            </label>

            <select
              value={selectedClass}
              onChange={(e) => setSelectedClass(e.target.value)}
              disabled={metadataLoading}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 font-semibold"
            >
              {classes.map((schoolClass) => (
                <option key={schoolClass.id} value={schoolClass.id}>
                  {schoolClass.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Statistics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3 no-print">
        {[
          {
            label: 'Total Pupils',
            value: stats.totalStudents,
            color: 'text-slate-900',
          },
          {
            label: 'Class Average',
            value: `${stats.classAverage}%`,
            color: 'text-indigo-600',
          },
          {
            label: 'Highest Average',
            value: `${stats.highestAverage}%`,
            color: 'text-emerald-600',
          },
          {
            label: 'Lowest Average',
            value: `${stats.lowestAverage}%`,
            color: 'text-rose-600',
          },
          {
            label: 'Class Pass Rate',
            value: `${stats.overallPassRate}%`,
            color: 'text-teal-600',
          },
        ].map((item) => (
          <div
            key={item.label}
            className="bg-white rounded-xl shadow-xs border border-slate-200 p-3 sm:p-3.5 text-center"
          >
            <span className="text-[10px] text-slate-400 uppercase font-bold tracking-wider block">
              {item.label}
            </span>

            <p className={`text-xl font-bold mt-1 ${item.color}`}>
              {item.value}
            </p>
          </div>
        ))}
      </div>

      {/* Print Header */}
      <div className="hidden print:block text-center pb-4 border-b border-black mb-4">
        <h1 className="text-xl font-black uppercase tracking-wide">
          {broadsheetData?.school?.name ||
            'HAPPY HOME EDUCATIONAL CENTRE'}
        </h1>

        <p className="text-xs uppercase font-medium">
          {broadsheetData?.school?.address}
        </p>

        <p className="text-sm font-bold uppercase mt-1">
          OFFICIAL MASTER RESULT BROADSHEET —{' '}
          {broadsheetData?.className} (
          {broadsheetData?.sessionName} •{' '}
          {broadsheetData?.termName})
        </p>
      </div>

      {/* Error Message */}
      {errorMessage && !loading && (
        <div className="bg-rose-50 border border-rose-200 rounded-lg p-4 text-sm text-rose-700 no-print">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold">
                Broadsheet could not be loaded
              </p>
              <p className="mt-1">{errorMessage}</p>

              <button
                onClick={loadBroadsheet}
                className="mt-3 inline-flex items-center gap-2 font-semibold underline"
              >
                <RefreshCw className="w-4 h-4" />
                Try again
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Broadsheet Table */}
      <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden broadsheet-print-container">
        {metadataLoading || loading ? (
          <div className="py-20 text-center text-slate-400 text-xs">
            <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Compiling class master broadsheet...
          </div>
        ) : errorMessage ? (
          <div className="py-12 text-center text-slate-400 text-xs">
            Please correct the error above and try again.
          </div>
        ) : rows.length === 0 ? (
          <div className="py-20 text-center text-slate-400 text-xs px-4">
            <AlertCircle className="w-8 h-8 mx-auto mb-2" />
            No registered pupils found in this class.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100/90 border-b-2 border-slate-300 text-slate-800 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-3 px-2 text-center w-12 sticky left-0 bg-slate-100 z-10 border-r border-slate-200">
                    Pos.
                  </th>

                  <th className="py-3 px-3 min-w-[170px] sticky left-12 bg-slate-100 z-10 border-r border-slate-200">
                    Pupil Name &amp; No.
                  </th>

                  <th className="py-3 px-2 text-center w-12 border-r border-slate-200">
                    Gen
                  </th>

                  {subjects.map((subject) => (
                    <th
                      key={subject.id}
                      className="py-3 px-2 text-center min-w-[50px] border-r border-slate-200"
                      title={subject.name}
                    >
                      <span className="truncate block font-mono">
                        {subject.code || subject.name}
                      </span>
                    </th>
                  ))}

                  <th className="py-3 px-2 text-center w-16 bg-indigo-50 font-black border-r border-slate-200">
                    Total
                  </th>

                  <th className="py-3 px-2 text-center w-16 bg-blue-50 font-black border-r border-slate-200">
                    Avg %
                  </th>

                  <th className="py-3 px-2 text-center w-12 bg-slate-50 font-black border-r border-slate-200">
                    Grd
                  </th>

                  <th className="py-3 px-2 text-center w-12 text-emerald-700">
                    Pass
                  </th>

                  <th className="py-3 px-2 text-center w-12 text-rose-700">
                    Fail
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr
                    key={row.studentId}
                    className={`hover:bg-slate-50/80 transition-colors ${
                      row.position === 1
                        ? 'bg-amber-50/30'
                        : row.position === 2
                          ? 'bg-slate-50/50'
                          : row.position === 3
                            ? 'bg-orange-50/20'
                            : ''
                    }`}
                  >
                    <td className="py-2.5 px-2 text-center font-bold sticky left-0 bg-white z-10 border-r border-slate-200">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-black ${
                          row.position === 1
                            ? 'bg-amber-400 text-amber-950'
                            : row.position === 2
                              ? 'bg-slate-300 text-slate-900'
                              : row.position === 3
                                ? 'bg-orange-300 text-orange-950'
                                : 'text-slate-600'
                        }`}
                      >
                        {formatOrdinal(row.position)}
                      </span>
                    </td>

                    <td className="py-2.5 px-3 sticky left-12 bg-white z-10 border-r border-slate-200">
                      <p className="font-bold text-slate-900 truncate max-w-[160px]">
                        {row.studentName}
                      </p>

                      <p className="text-[10px] text-slate-400 font-mono">
                        {row.admissionNumber}
                      </p>
                    </td>

                    <td className="py-2.5 px-2 text-center border-r border-slate-200 text-slate-500 font-medium text-[11px]">
                      {row.gender?.charAt(0).toUpperCase() || '—'}
                    </td>

                    {subjects.map((subject) => {
                      const score = row.subjectScores?.[subject.id];

                      const isPass =
                        score !== undefined &&
                        score !== null &&
                        score >= 40;

                      return (
                        <td
                          key={subject.id}
                          className={`py-2 px-1 text-center font-mono border-r border-slate-100 ${
                            score === undefined || score === null
                              ? 'text-slate-300'
                              : isPass
                                ? 'font-medium text-slate-800'
                                : 'font-bold text-rose-600 bg-rose-50/30'
                          }`}
                        >
                          {score ?? '—'}
                        </td>
                      );
                    })}

                    <td className="py-2.5 px-2 text-center font-mono font-bold text-slate-900 bg-indigo-50/50 border-r border-slate-200">
                      {row.totalScore}
                    </td>

                    <td className="py-2.5 px-2 text-center font-mono font-black text-indigo-700 bg-blue-50/50 border-r border-slate-200">
                      {row.averageScore}%
                    </td>

                    <td className="py-2.5 px-2 text-center font-bold border-r border-slate-200">
                      <span
                        className={`inline-block w-6 py-0.5 rounded text-[11px] font-black ${
                          row.overallGrade === 'A'
                            ? 'bg-emerald-100 text-emerald-800'
                            : row.overallGrade === 'B'
                              ? 'bg-blue-100 text-blue-800'
                              : row.overallGrade === 'C'
                                ? 'bg-cyan-100 text-cyan-800'
                                : row.overallGrade === 'D'
                                  ? 'bg-amber-100 text-amber-800'
                                  : row.overallGrade === 'E'
                                    ? 'bg-orange-100 text-orange-800'
                                    : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {row.overallGrade || '—'}
                      </span>
                    </td>

                    <td className="py-2.5 px-2 text-center font-bold text-emerald-700">
                      {row.passedCount}
                    </td>

                    <td className="py-2.5 px-2 text-center font-bold text-rose-600">
                      {row.failedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
